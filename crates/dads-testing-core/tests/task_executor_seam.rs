//! Proves the scheduler runs every dispatched unit through the public `TaskExecutor` seam: DAG
//! ordering, parallel slots, blocking, receipt caching, and args batching all work with an
//! in-memory executor and an in-memory receipt store.
//!
//! Every manifest names executables that do not exist, so a unit that leaked past the seam into the
//! local process runner would fail with "Task could not start" instead of the mock's output.

mod executor_seam_support;

use dads_testing_core::{
    AttributedBatchOutcome, AttributedBatchRequest, NativeRequest, Operation,
    PROTOCOL_SCHEMA_VERSION, RunResult, TaskCommand, TaskExecutionRequest, TaskExecutor,
    TaskReceiptStore, TaskRunResult, execute_request_with_executor,
};
use executor_seam_support::{MemoryReceiptStore, TestResult, Workspace, find, ids, mock_result};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::error::Error;
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

#[derive(Debug, Clone)]
struct UnitCall {
    ids: Vec<String>,
    receipt_keys: Vec<Option<String>>,
    command: TaskCommand,
}

#[derive(Default)]
struct Concurrency {
    in_flight: usize,
    arrived: usize,
    peak: usize,
}

/// Records every unit and answers without spawning anything. A unit fails when its command carries
/// the argument `fail` or `bad`. No task here is Vitest-narrowed, so attributed batches are only
/// counted.
#[derive(Default)]
struct MockExecutor {
    calls: Mutex<Vec<UnitCall>>,
    attributed: AtomicUsize,
    concurrency: Mutex<Concurrency>,
    arrivals: Condvar,
    /// When non-zero, each call waits (bounded) until this many calls have arrived, so a run that
    /// dispatches in parallel shows the overlap in `peak`.
    rendezvous: usize,
}

impl MockExecutor {
    fn calls(&self) -> Vec<UnitCall> {
        self.calls.lock().map(|c| c.clone()).unwrap_or_default()
    }

    fn unit_ids(&self) -> Vec<Vec<String>> {
        self.calls().into_iter().map(|call| call.ids).collect()
    }

    fn peak(&self) -> usize {
        self.concurrency.lock().map(|c| c.peak).unwrap_or(0)
    }

    fn enter(&self) {
        let Ok(mut state) = self.concurrency.lock() else {
            return;
        };
        state.in_flight += 1;
        state.arrived += 1;
        state.peak = state.peak.max(state.in_flight);
        self.arrivals.notify_all();
        let target = self.rendezvous;
        let _ = self
            .arrivals
            .wait_timeout_while(state, Duration::from_secs(5), |s| s.arrived < target);
    }

    fn leave(&self) {
        if let Ok(mut state) = self.concurrency.lock() {
            state.in_flight = state.in_flight.saturating_sub(1);
        }
    }
}

impl TaskExecutor for MockExecutor {
    fn execute(&self, request: TaskExecutionRequest<'_>) -> TaskRunResult {
        self.enter();
        let ids: Vec<String> = request.tasks.iter().map(|t| t.id.clone()).collect();
        let passed = !request
            .command
            .args
            .iter()
            .any(|arg| arg == "fail" || arg == "bad");
        let first = ids.first().cloned().unwrap_or_default();
        let text = format!("mock ran {}", ids.join(","));
        if let Ok(mut calls) = self.calls.lock() {
            calls.push(UnitCall {
                receipt_keys: request
                    .tasks
                    .iter()
                    .map(|t| t.receipt_key.clone())
                    .collect(),
                ids,
                command: request.command,
            });
        }
        self.leave();
        mock_result(&first, passed, text)
    }

    fn execute_attributed_batch(&self, _: AttributedBatchRequest<'_>) -> AttributedBatchOutcome {
        self.attributed.fetch_add(1, Ordering::SeqCst);
        AttributedBatchOutcome {
            results: Vec::new(),
            isolate_for_read_guard: false,
        }
    }
}

fn task(id: &str, depends_on: &[&str], execution: Value) -> Value {
    json!({
        "id": id,
        "project": "fixture",
        "kind": "custom",
        "execution": execution,
        "dependsOn": depends_on,
        "impact": { "mode": "project", "paths": ["src/input.js"] },
    })
}

fn mock(script: &str) -> Value {
    json!({ "executable": "dads-mock-not-installed", "args": [script] })
}

fn lint(id: &str, item: &str) -> Value {
    task(
        id,
        &[],
        json!({
            "executable": "dads-mock-lint",
            "args": ["--check", item],
            "batch": { "maxSize": 8, "groupKey": "lint" },
        }),
    )
}

fn write_manifest(workspace: &Workspace, tasks: &[Value]) -> TestResult {
    let task_ids: Vec<&Value> = tasks.iter().map(|task| &task["id"]).collect();
    let manifest = json!({
        "schemaVersion": 1,
        "workspace": { "root": ".", "fullFallback": { "taskIds": task_ids } },
        "projects": [{ "id": "fixture", "root": "src", "fallbackDependencies": [] }],
        "tasks": tasks,
    });
    fs::create_dir_all(workspace.0.join("src"))?;
    fs::write(workspace.0.join("src/input.js"), "export const x = 1;\n")?;
    fs::write(workspace.0.join("dads.testing.json"), manifest.to_string())?;
    Ok(())
}

fn run_only(
    workspace: &Workspace,
    task_ids: &[&str],
    jobs: u32,
    store: Option<&dyn TaskReceiptStore>,
    executor: &MockExecutor,
) -> Result<RunResult, Box<dyn Error>> {
    let response = execute_request_with_executor(
        NativeRequest {
            schema_version: PROTOCOL_SCHEMA_VERSION,
            operation: Operation::Run,
            workspace_root: workspace.0.to_string_lossy().into_owned(),
            only: true,
            task_ids: task_ids.iter().map(|id| (*id).to_owned()).collect(),
            jobs: Some(jobs),
            cache: store.is_some(),
            ..NativeRequest::default()
        },
        None,
        store,
        executor,
    );
    assert!(response.ok, "{response:?}");
    assert_eq!(executor.attributed.load(Ordering::SeqCst), 0);
    Ok(response
        .result
        .ok_or("missing operation result")?
        .run
        .ok_or("missing run result")?)
}

const DAG_IDS: [&str; 7] = [
    "fixture:p1",
    "fixture:p2",
    "fixture:p3",
    "fixture:root",
    "fixture:after-p1",
    "fixture:after-root",
    "fixture:after-blocked",
];

#[test]
fn dag_runs_in_parallel_and_blocks_dependents_through_the_executor() -> TestResult {
    let workspace = Workspace::create("dag")?;
    write_manifest(
        &workspace,
        &[
            task("fixture:p1", &[], mock("pass")),
            task("fixture:p2", &[], mock("pass")),
            task("fixture:p3", &[], mock("pass")),
            task("fixture:root", &[], mock("fail")),
            task(
                "fixture:after-p1",
                &["fixture:p1", "fixture:p2"],
                mock("pass"),
            ),
            task("fixture:after-root", &["fixture:root"], mock("pass")),
            task(
                "fixture:after-blocked",
                &["fixture:after-root"],
                mock("pass"),
            ),
        ],
    )?;
    let executor = MockExecutor {
        rendezvous: 4,
        ..MockExecutor::default()
    };
    let run = run_only(&workspace, &DAG_IDS, 4, None, &executor)?;

    assert_eq!(
        executor.peak(),
        4,
        "four independent tasks share four slots"
    );
    assert_eq!(run.exit_code, 1);
    assert_eq!(run.counts.executed, 5);
    assert_eq!(run.counts.failed, 1);
    assert_eq!(run.counts.blocked, 2);
    for id in ["fixture:p1", "fixture:p2", "fixture:p3", "fixture:after-p1"] {
        let result = find(&run, id)?;
        assert_eq!(
            (result.status.as_str(), result.exit_code),
            ("executed", Some(0))
        );
        let stdout = result.stdout.as_ref().ok_or("missing stdout")?;
        assert_eq!(stdout.text, format!("mock ran {id}"));
        assert!(
            result.error.is_none(),
            "{id} leaked to a process: {result:?}"
        );
    }
    assert_eq!(find(&run, "fixture:root")?.exit_code, Some(7));
    assert_eq!(find(&run, "fixture:after-root")?.status, "blocked");
    assert_eq!(find(&run, "fixture:after-blocked")?.status, "blocked");

    let calls = executor.unit_ids();
    assert_eq!(calls.len(), 5, "blocked tasks never reach the executor");
    let position = |id: &str| calls.iter().position(|c| c == &[id.to_owned()]);
    let dependent = position("fixture:after-p1").ok_or("dependent never ran")?;
    for prerequisite in ["fixture:p1", "fixture:p2"] {
        assert!(position(prerequisite).ok_or("prerequisite never ran")? < dependent);
    }
    Ok(())
}

#[test]
fn cache_hits_bypass_the_executor_and_misses_record_receipts() -> TestResult {
    let workspace = Workspace::create("cache")?;
    write_manifest(
        &workspace,
        &[
            task("fixture:a", &[], mock("pass")),
            task("fixture:b", &["fixture:a"], mock("pass")),
            task("fixture:broken", &[], mock("fail")),
        ],
    )?;
    let store = MemoryReceiptStore::default();
    let task_ids = ["fixture:a", "fixture:b", "fixture:broken"];

    let first = MockExecutor::default();
    let cold = run_only(&workspace, &task_ids, 2, Some(&store), &first)?;
    assert_eq!(cold.counts.cached, 0);
    assert_eq!(cold.counts.executed, 3);
    let first_calls = first.calls();
    assert_eq!(first_calls.len(), 3, "every miss executes");
    for call in &first_calls {
        let expected: Vec<Option<String>> = call
            .ids
            .iter()
            .map(|id| Some(format!("key-{id}")))
            .collect();
        assert_eq!(call.receipt_keys, expected, "executor sees the receipt key");
    }
    assert_eq!(
        store.keys(),
        ids(&["key-fixture:a", "key-fixture:b"]),
        "only passing misses are recorded"
    );

    let second = MockExecutor::default();
    let warm = run_only(&workspace, &task_ids, 2, Some(&store), &second)?;
    assert_eq!(warm.counts.cached, 2);
    assert!(find(&warm, "fixture:a")?.cached);
    let cached_b = find(&warm, "fixture:b")?;
    assert!(cached_b.cached);
    let stdout = cached_b.stdout.as_ref().ok_or("missing stdout")?;
    assert_eq!(
        stdout.text, "mock ran fixture:b",
        "cached output is replayed"
    );
    assert_eq!(
        second.unit_ids(),
        vec![vec!["fixture:broken".to_owned()]],
        "only the uncached failure reaches the executor"
    );
    Ok(())
}

const LINT_IDS: [&str; 3] = ["fixture:lint-a", "fixture:lint-b", "fixture:lint-c"];

#[test]
fn args_batches_route_through_the_executor_as_one_merged_command() -> TestResult {
    let workspace = Workspace::create("args")?;
    write_manifest(
        &workspace,
        &[
            lint(LINT_IDS[0], "a"),
            lint(LINT_IDS[1], "b"),
            lint(LINT_IDS[2], "c"),
        ],
    )?;
    let executor = MockExecutor::default();
    let run = run_only(&workspace, &LINT_IDS, 4, None, &executor)?;

    assert_eq!(run.exit_code, 0);
    assert_eq!(run.counts.executed, 3);
    let calls = executor.calls();
    let [batch] = calls.as_slice() else {
        return Err(format!("expected one batched unit, got {calls:?}").into());
    };
    assert_eq!(batch.ids, LINT_IDS.map(str::to_owned));
    assert_eq!(batch.command.executable, "dads-mock-lint");
    assert_eq!(batch.command.args, ["--check", "a", "b", "c"]);
    for id in LINT_IDS {
        let stdout = find(&run, id)?.stdout.as_ref().ok_or("missing stdout")?;
        assert_eq!(stdout.text, format!("mock ran {}", LINT_IDS.join(",")));
    }
    Ok(())
}

#[test]
fn failed_args_batches_are_isolated_into_single_executor_calls() -> TestResult {
    let workspace = Workspace::create("args-isolate")?;
    write_manifest(
        &workspace,
        &[
            lint(LINT_IDS[0], "a"),
            lint(LINT_IDS[1], "bad"),
            lint(LINT_IDS[2], "c"),
        ],
    )?;
    let executor = MockExecutor::default();
    let run = run_only(&workspace, &LINT_IDS, 4, None, &executor)?;

    assert_eq!(run.exit_code, 1);
    assert_eq!(run.counts.failed, 1);
    assert_eq!(find(&run, LINT_IDS[0])?.status, "executed");
    assert_eq!(find(&run, LINT_IDS[1])?.status, "failed");
    assert_eq!(find(&run, LINT_IDS[2])?.status, "executed");
    let calls = executor.unit_ids();
    assert_eq!(
        calls.len(),
        4,
        "one failed batch, then three isolated singles"
    );
    assert_eq!(calls[0], LINT_IDS.map(str::to_owned));
    let singles: BTreeSet<Vec<String>> = calls[1..].iter().cloned().collect();
    let expected: BTreeSet<Vec<String>> =
        LINT_IDS.iter().map(|id| vec![(*id).to_owned()]).collect();
    assert_eq!(singles, expected);
    Ok(())
}
