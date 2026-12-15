//! Proves narrowed Vitest tasks reach a `TaskExecutor` as one attributed batch: each member carries
//! its selected files and receipt key, results map back per member, an unreported member fails
//! closed, and only attributed passes are recorded as receipts.

mod executor_seam_support;

use dads_testing_core::graph::{ChangedModuleEvidence, DependencyGraph, ModuleNode};
use dads_testing_core::{
    AttributedBatchMember, AttributedBatchOutcome, AttributedBatchRequest, NativeRequest,
    Operation, PROTOCOL_SCHEMA_VERSION, RunResult, TaskCommand, TaskExecutionRequest, TaskExecutor,
    TaskReceiptStore, TaskRunResult, execute_request_with_executor,
};
use executor_seam_support::{MemoryReceiptStore, TestResult, Workspace, find, ids, mock_result};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::error::Error;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Answers attributed batches without spawning anything: a member fails when it selected a file
/// under `fail/`, and `omit_member` is left out of the results entirely. A plain unit is never
/// expected here, so it is counted and failed.
struct BatchExecutor {
    batches: Mutex<Vec<(Vec<AttributedBatchMember>, TaskCommand)>>,
    units: AtomicUsize,
    omit_member: &'static str,
}

impl TaskExecutor for BatchExecutor {
    fn execute(&self, request: TaskExecutionRequest<'_>) -> TaskRunResult {
        self.units.fetch_add(1, Ordering::SeqCst);
        let id = request.tasks.first().map_or("", |task| task.id.as_str());
        mock_result(id, false, "unexpected unit".into())
    }

    fn execute_attributed_batch(
        &self,
        request: AttributedBatchRequest<'_>,
    ) -> AttributedBatchOutcome {
        let results = request
            .members
            .iter()
            .filter(|member| member.id != self.omit_member)
            .map(|member| {
                let passed = !member.selected_files.iter().any(|f| f.starts_with("fail/"));
                mock_result(&member.id, passed, format!("mock attributed {}", member.id))
            })
            .collect();
        if let Ok(mut batches) = self.batches.lock() {
            batches.push((request.members, request.command));
        }
        AttributedBatchOutcome {
            results,
            isolate_for_read_guard: false,
        }
    }
}

fn git(dir: &Path, args: &[&str]) -> TestResult {
    let status = Command::new("git").args(args).current_dir(dir).status()?;
    assert!(status.success(), "git {args:?} failed");
    Ok(())
}

fn vitest_task(project: &str) -> Value {
    json!({
        "id": format!("{project}:test"),
        "project": project,
        "kind": "test",
        "cache": true,
        "execution": {
            "executable": "dads-mock-vitest",
            "args": ["run"],
            "fileNarrowing": { "suffixes": [".test.ts"] },
            "batch": { "maxSize": 8, "groupKey": "vitest", "mode": "vitest-files" }
        },
        "dependsOn": [],
        "impact": { "mode": "reachability", "paths": [] }
    })
}

fn test_file(project: &str) -> String {
    format!("{project}/unit.test.ts")
}

/// A git workspace in which every project changed its one narrowed test file since `HEAD`.
fn narrowed_workspace(projects: &[&str]) -> Result<Workspace, Box<dyn Error>> {
    let workspace = Workspace::create("vitest")?;
    let dir = &workspace.0;
    for project in projects {
        fs::create_dir_all(dir.join(project))?;
        fs::write(dir.join(test_file(project)), "export const v = 1;\n")?;
    }
    let manifest = json!({
        "schemaVersion": 1,
        "workspace": {
            "root": ".",
            "fullFallback": { "taskIds": projects.iter().map(|p| format!("{p}:test")).collect::<Vec<_>>() }
        },
        "projects": projects.iter().map(|p| json!({ "id": p, "root": p, "fallbackDependencies": [] })).collect::<Vec<_>>(),
        "tasks": projects.iter().map(|p| vitest_task(p)).collect::<Vec<_>>(),
    });
    fs::write(dir.join("dads.testing.json"), manifest.to_string())?;
    git(dir, &["init", "-q"])?;
    git(dir, &["add", "."])?;
    git(
        dir,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@e.invalid",
            "commit",
            "-qm",
            "init",
        ],
    )?;
    for project in projects {
        fs::write(dir.join(test_file(project)), "export const v = 2;\n")?;
    }
    Ok(workspace)
}

fn changed_graph(projects: &[&str]) -> DependencyGraph {
    let nodes = projects
        .iter()
        .map(|p| ModuleNode {
            path: test_file(p),
            language: "typescript".into(),
            declarations: Vec::new(),
            references: Vec::new(),
            imports: Vec::new(),
        })
        .collect();
    let evidence = projects
        .iter()
        .map(|p| ChangedModuleEvidence {
            path: test_file(p),
            changed_exports: BTreeSet::new(),
            every_hunk_is_attributed: true,
            semantic_change: true,
            type_only_change: false,
            module_eval_changed: false,
            changed_type_exports: None,
        })
        .collect();
    DependencyGraph::new(nodes, Vec::new()).with_changed_module_evidence(evidence)
}

fn run_narrowed(
    workspace: &Workspace,
    graph: DependencyGraph,
    store: &dyn TaskReceiptStore,
    executor: &dyn TaskExecutor,
) -> Result<RunResult, Box<dyn Error>> {
    let response = execute_request_with_executor(
        NativeRequest {
            schema_version: PROTOCOL_SCHEMA_VERSION,
            operation: Operation::Run,
            workspace_root: workspace.0.display().to_string(),
            base: Some("HEAD".into()),
            jobs: Some(4),
            cache: true,
            ..NativeRequest::default()
        },
        Some(graph),
        Some(store),
        executor,
    );
    assert!(response.ok, "{response:?}");
    Ok(response
        .result
        .ok_or("missing result")?
        .run
        .ok_or("missing run")?)
}

#[test]
fn attributed_vitest_batches_route_through_the_executor_per_member() -> TestResult {
    let projects = ["alpha", "fail", "gamma", "omitted"];
    let workspace = narrowed_workspace(&projects)?;
    let executor = BatchExecutor {
        batches: Mutex::new(Vec::new()),
        units: AtomicUsize::new(0),
        omit_member: "omitted:test",
    };
    let store = MemoryReceiptStore::default();
    let run = run_narrowed(&workspace, changed_graph(&projects), &store, &executor)?;

    assert_eq!(executor.units.load(Ordering::SeqCst), 0);
    let batches = executor.batches.lock().map_err(|_| "poisoned")?;
    let [(members, command)] = batches.as_slice() else {
        return Err("expected exactly one attributed batch".into());
    };
    assert_eq!(command.executable, "dads-mock-vitest");
    assert_eq!(
        command.args,
        ["run"],
        "member files are appended by the executor"
    );
    assert_eq!(members.len(), projects.len());
    for member in members {
        let project = member.id.trim_end_matches(":test");
        assert_eq!(member.selected_files, [test_file(project)]);
        assert_eq!(member.receipt_key, Some(format!("key-{}", member.id)));
    }

    assert_eq!(find(&run, "alpha:test")?.status, "executed");
    assert_eq!(find(&run, "gamma:test")?.status, "executed");
    assert_eq!(find(&run, "fail:test")?.status, "failed");
    let omitted = find(&run, "omitted:test")?;
    assert_eq!(
        omitted.status, "failed",
        "an unreported member fails closed"
    );
    assert!(
        omitted
            .error
            .as_deref()
            .is_some_and(|e| e.contains("did not report"))
    );
    assert_eq!(
        store.keys(),
        ids(&["key-alpha:test", "key-gamma:test"]),
        "only attributed passes are recorded"
    );
    Ok(())
}
