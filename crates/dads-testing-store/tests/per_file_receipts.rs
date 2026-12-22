//! A narrowed Vitest task keeps a receipt for each test file it proves, so a later run executes
//! only the files whose own inputs changed.

#[allow(dead_code)]
mod support;

use dads_testing_core::graph::{
    ChangedModuleEvidence, DependencyGraph, GraphUncertainty, GraphUncertaintyScope, ModuleNode,
};
use dads_testing_core::{
    AttributedBatchOutcome, AttributedBatchRequest, LocalProcessExecutor, NativeRequest, Operation,
    RunResult, TaskExecutionRequest, TaskExecutor, TaskOutput, TaskReceiptEntry,
    TaskReceiptRequest, TaskReceiptStore, TaskRunResult, UndeclaredRead,
    execute_request_with_executor,
};
use dads_testing_store::FileReceiptStore;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::sync::Mutex;
use support::{TempDir, changed_evidence, commit_all, git, mod_node, write_file};

type TestResult = Result<(), Box<dyn Error>>;

const TEST_FILES: [&str; 3] = [
    "suite/test-a.test.ts",
    "suite/test-b.test.ts",
    "suite/test-c.test.ts",
];
const DOMAINS: [&str; 3] = [
    "suite/domain-a.ts",
    "suite/domain-b.ts",
    "suite/domain-c.ts",
];

/// The real receipt store, remembering which selection each recorded key was computed for.
struct SelectionStore {
    inner: FileReceiptStore,
    selections: Mutex<BTreeMap<String, Vec<String>>>,
    recorded: Mutex<BTreeSet<Vec<String>>>,
}

impl SelectionStore {
    fn take_recorded(&self) -> BTreeSet<Vec<String>> {
        self.recorded
            .lock()
            .map(|mut recorded| std::mem::take(&mut *recorded))
            .unwrap_or_default()
    }
}

impl TaskReceiptStore for SelectionStore {
    fn begin_run(&self) {
        self.inner.begin_run();
    }

    fn compute_key(&self, request: &TaskReceiptRequest<'_>) -> Option<String> {
        let key = self.inner.compute_key(request)?;
        if let Ok(mut selections) = self.selections.lock() {
            selections.insert(key.clone(), request.selected_files.to_vec());
        }
        Some(key)
    }

    fn lookup(&self, key: &str) -> Option<TaskReceiptEntry> {
        self.inner.lookup(key)
    }

    fn record_pass(&self, key: &str, entry: &TaskReceiptEntry) {
        self.inner.record_pass(key, entry);
        let selection = self
            .selections
            .lock()
            .ok()
            .and_then(|selections| selections.get(key).cloned());
        if let (Some(selection), Ok(mut recorded)) = (selection, self.recorded.lock()) {
            recorded.insert(selection);
        }
    }
}

/// How the fake runner misbehaves, if at all.
#[derive(Default)]
struct Behavior {
    failing_file: Option<&'static str>,
    unreported_file: Option<&'static str>,
    undeclared_read_in: Option<&'static str>,
    refuses_shared_guard: bool,
}

/// Runs nothing, and logs the test files of every command it is handed.
#[derive(Default)]
struct RecordingExecutor {
    behavior: Behavior,
    attributed: Mutex<Vec<Vec<String>>>,
    plain: Mutex<Vec<Vec<String>>>,
}

impl RecordingExecutor {
    fn with(behavior: Behavior) -> Self {
        Self {
            behavior,
            ..Self::default()
        }
    }

    fn result(&self, id: &str, files: &[String]) -> TaskRunResult {
        let touches = |file: Option<&str>| file.is_some_and(|file| files.iter().any(|f| f == file));
        let failed = touches(self.behavior.failing_file);
        TaskRunResult {
            id: id.to_owned(),
            status: if failed { "failed" } else { "executed" }.to_owned(),
            exit_code: Some(i32::from(failed)),
            duration_ms: Some(1),
            stdout: Some(TaskOutput {
                text: format!("ran {}", files.join(" ")),
                truncated: false,
            }),
            stderr: None,
            error: None,
            cached: false,
            undeclared_reads: if touches(self.behavior.undeclared_read_in) {
                vec![UndeclaredRead {
                    path: "secret.json".to_owned(),
                    location: None,
                    api: Some("readFileSync".to_owned()),
                    selected_file: None,
                }]
            } else {
                Vec::new()
            },
        }
    }
}

impl TaskExecutor for RecordingExecutor {
    fn execute(&self, request: TaskExecutionRequest<'_>) -> TaskRunResult {
        let files: Vec<String> = request
            .command
            .args
            .iter()
            .filter(|arg| arg.ends_with(".test.ts"))
            .cloned()
            .collect();
        let id = request.tasks.first().map_or("", |task| task.id.as_str());
        let result = self.result(id, &files);
        if let Ok(mut plain) = self.plain.lock() {
            plain.push(files);
        }
        result
    }

    fn execute_attributed_batch(
        &self,
        request: AttributedBatchRequest<'_>,
    ) -> AttributedBatchOutcome {
        let files = request
            .members
            .iter()
            .flat_map(|member| member.selected_files.clone())
            .collect();
        if let Ok(mut attributed) = self.attributed.lock() {
            attributed.push(files);
        }
        AttributedBatchOutcome {
            results: request
                .members
                .iter()
                .filter(|member| {
                    let unreported = self.behavior.unreported_file;
                    unreported.is_none_or(|file| !member.selected_files.iter().any(|f| f == file))
                })
                .map(|member| self.result(&member.id, &member.selected_files))
                .collect(),
            isolate_for_read_guard: self.behavior.refuses_shared_guard,
        }
    }
}

struct Suite {
    root: TempDir,
    _cache: TempDir,
    store: SelectionStore,
    uncertainties: Vec<GraphUncertainty>,
}

/// What one run did: its result, and the files of every attributed and plain command.
struct Ran {
    run: RunResult,
    attributed: Vec<Vec<String>>,
    plain: Vec<Vec<String>>,
}

impl Suite {
    fn new(executable: &str) -> Result<Self, Box<dyn Error>> {
        Self::with_file(executable, "README.md", "")
    }

    /// `path` holds `source` in the base commit, so it is an input but never a change.
    fn with_file(executable: &str, path: &str, source: &str) -> Result<Self, Box<dyn Error>> {
        let root = TempDir::new("per-file")?;
        let cache = TempDir::new("per-file-cache")?;
        let manifest = json!({
            "schemaVersion": 1,
            "workspace": { "root": ".", "fullFallback": { "taskIds": ["suite:test"] } },
            "projects": [{ "id": "suite", "root": "suite", "fallbackDependencies": [] }],
            "tasks": [{
                "id": "suite:test",
                "project": "suite",
                "kind": "test",
                "cache": true,
                "execution": {
                    "executable": executable,
                    "args": ["run"],
                    "fileNarrowing": { "suffixes": [".test.ts"] }
                },
                "dependsOn": [],
                "impact": { "mode": "reachability", "paths": [] }
            }]
        });
        write_file(&root.0, "dads.testing.json", &manifest.to_string())?;
        for path in TEST_FILES.iter().chain(&DOMAINS) {
            write_file(&root.0, path, "export const value = 0;\n")?;
        }
        write_file(&root.0, path, source)?;
        git(&root.0, &["init", "-q"])?;
        commit_all(&root.0)?;
        let suite = Self {
            store: SelectionStore {
                inner: FileReceiptStore::for_cache_dir(&cache.0),
                selections: Mutex::default(),
                recorded: Mutex::default(),
            },
            root,
            _cache: cache,
            uncertainties: Vec::new(),
        };
        for domain in DOMAINS {
            suite.edit(domain, 1)?;
        }
        Ok(suite)
    }

    fn edit(&self, path: &str, value: u32) -> TestResult {
        let source = format!("export const value = {value};\n");
        write_file(&self.root.0, path, &source)
    }

    fn run(&self, changed: &[&str], executor: &RecordingExecutor) -> Result<Ran, Box<dyn Error>> {
        let run = self.run_with(changed, executor)?;
        let take = |log: &Mutex<Vec<Vec<String>>>| {
            log.lock()
                .map(|mut log| std::mem::take(&mut *log))
                .unwrap_or_default()
        };
        Ok(Ran {
            run,
            attributed: take(&executor.attributed),
            plain: take(&executor.plain),
        })
    }

    /// Plans and runs the task against a graph in which `changed` differ from `HEAD`.
    fn run_with(
        &self,
        changed: &[&str],
        executor: &dyn TaskExecutor,
    ) -> Result<RunResult, Box<dyn Error>> {
        let nodes: Vec<ModuleNode> = TEST_FILES
            .iter()
            .zip(DOMAINS)
            .flat_map(|(test, domain)| {
                [
                    mod_node(test, &[], &[domain]),
                    mod_node(domain, &["value"], &[]),
                ]
            })
            .collect();
        let evidence: Vec<ChangedModuleEvidence> = changed
            .iter()
            .map(|path| changed_evidence(path, "value"))
            .collect();
        let graph = DependencyGraph::new(nodes, self.uncertainties.clone())
            .with_changed_module_evidence(evidence);
        let response = execute_request_with_executor(
            NativeRequest {
                operation: Operation::Run,
                workspace_root: self.root.0.display().to_string(),
                base: Some("HEAD".to_owned()),
                cache: true,
                ..NativeRequest::default()
            },
            Some(graph),
            Some(&self.store),
            executor,
        );
        assert!(response.ok, "{response:?}");
        let result = response.result.ok_or("missing result")?;
        result.run.ok_or_else(|| "missing run".into())
    }
}

fn selections(files: &[&[&str]]) -> BTreeSet<Vec<String>> {
    files
        .iter()
        .map(|files| files.iter().map(|file| (*file).to_owned()).collect())
        .collect()
}

#[test]
fn only_the_file_whose_dependency_changed_runs_again() -> TestResult {
    let suite = Suite::new("vitest")?;
    let executor = RecordingExecutor::default();

    let first = suite.run(&DOMAINS, &executor)?;
    assert_eq!(first.attributed, [TEST_FILES]);
    assert!(first.plain.is_empty(), "{:?}", first.plain);
    assert_eq!(first.run.counts.cached_files, 0);
    assert_eq!(first.run.tasks[0].id, "suite:test");
    assert_eq!(first.run.tasks[0].status, "executed");
    let [a, b, c] = TEST_FILES;
    assert_eq!(
        suite.store.take_recorded(),
        selections(&[&[a], &[b], &[c], &TEST_FILES])
    );

    suite.edit(DOMAINS[0], 2)?;
    let second = suite.run(&DOMAINS, &executor)?;
    assert_eq!(second.run.counts.cached_files, 2);
    assert_eq!(second.run.counts.cached, 0);
    assert!(second.attributed.is_empty(), "{:?}", second.attributed);
    assert_eq!(second.plain, [[a]]);

    let third = suite.run(&DOMAINS, &executor)?;
    assert_eq!(third.run.counts.cached_files, 3);
    assert_eq!(third.run.counts.cached, 1);
    assert!(third.run.tasks[0].cached);
    assert!(third.attributed.is_empty() && third.plain.is_empty());
    Ok(())
}

#[test]
fn a_selection_never_run_together_is_cached_when_every_file_is() -> TestResult {
    let suite = Suite::new("vitest")?;
    let executor = RecordingExecutor::default();
    suite.run(&DOMAINS, &executor)?;

    suite.edit(DOMAINS[2], 0)?;
    let ran = suite.run(&DOMAINS[..2], &executor)?;
    assert!(ran.attributed.is_empty() && ran.plain.is_empty());
    assert_eq!(ran.run.counts.cached_files, 2);
    assert_eq!(ran.run.counts.cached, 1);
    assert!(ran.run.tasks[0].cached);
    Ok(())
}

#[test]
fn a_failing_file_leaves_no_receipt() -> TestResult {
    let suite = Suite::new("vitest")?;
    let [a, b, c] = TEST_FILES;
    let executor = RecordingExecutor::with(Behavior {
        failing_file: Some(b),
        ..Behavior::default()
    });

    let first = suite.run(&DOMAINS, &executor)?;
    assert_eq!(first.run.exit_code, 1);
    assert_eq!(first.run.tasks[0].status, "failed");
    assert_eq!(suite.store.take_recorded(), selections(&[&[a], &[c]]));

    let second = suite.run(&DOMAINS, &executor)?;
    assert_eq!(second.plain, [[b]]);
    assert_eq!(second.run.exit_code, 1);
    assert!(suite.store.take_recorded().is_empty());
    Ok(())
}

#[test]
fn a_runner_that_attributes_nothing_leaves_no_partial_receipts() -> TestResult {
    let suite = Suite::new("some-runner")?;
    let executor = RecordingExecutor::default();
    let first = suite.run(&DOMAINS, &executor)?;
    assert_eq!(first.plain, [TEST_FILES]);
    assert_eq!(suite.store.take_recorded(), selections(&[&TEST_FILES]));

    suite.edit(DOMAINS[0], 2)?;
    let second = suite.run(&DOMAINS, &executor)?;
    assert_eq!(second.plain, [TEST_FILES]);
    assert_eq!(second.run.counts.cached_files, 0);
    Ok(())
}

#[test]
fn an_unreported_file_reruns_the_task_whole_without_partial_receipts() -> TestResult {
    let suite = Suite::new("vitest")?;
    let executor = RecordingExecutor::with(Behavior {
        unreported_file: Some(TEST_FILES[1]),
        ..Behavior::default()
    });
    let ran = suite.run(&DOMAINS, &executor)?;
    assert_eq!(ran.attributed, [TEST_FILES]);
    assert_eq!(ran.plain, [TEST_FILES]);
    assert_eq!(ran.run.counts.executed, 1);
    assert_eq!(ran.run.exit_code, 0);
    assert_eq!(suite.store.take_recorded(), selections(&[&TEST_FILES]));
    Ok(())
}

#[test]
fn an_undeclared_read_in_the_run_leaves_no_receipts() -> TestResult {
    let suite = Suite::new("vitest")?;
    let executor = RecordingExecutor::with(Behavior {
        undeclared_read_in: Some(TEST_FILES[1]),
        ..Behavior::default()
    });
    suite.run(&DOMAINS, &executor)?;
    assert!(suite.store.take_recorded().is_empty());

    let refusing = RecordingExecutor::with(Behavior {
        undeclared_read_in: Some(TEST_FILES[1]),
        refuses_shared_guard: true,
        ..Behavior::default()
    });
    let ran = suite.run(&DOMAINS, &refusing)?;
    assert_eq!(ran.plain, [TEST_FILES], "a refused run is repeated whole");
    assert!(suite.store.take_recorded().is_empty());
    Ok(())
}

#[test]
fn a_file_with_an_unbounded_closure_always_runs_while_its_siblings_hit() -> TestResult {
    let mut suite = Suite::new("vitest")?;
    suite.uncertainties.push(GraphUncertainty {
        path: DOMAINS[0].to_owned(),
        code: "unresolved-local-module".to_owned(),
        message: "cannot resolve './missing'".to_owned(),
        scope: GraphUncertaintyScope::ReachedModule,
        location: None,
    });
    let [a, b, c] = TEST_FILES;
    let executor = RecordingExecutor::default();
    let first = suite.run(&DOMAINS, &executor)?;
    assert_eq!(first.attributed, [TEST_FILES]);
    assert_eq!(suite.store.take_recorded(), selections(&[&[b], &[c]]));

    let second = suite.run(&DOMAINS, &executor)?;
    assert_eq!(second.plain, [[a]]);
    assert_eq!(second.run.counts.cached_files, 2);
    assert!(suite.store.take_recorded().is_empty());
    Ok(())
}

/// The import graph does not see a file that something loads by path, so a source that names a
/// sibling module, or configuration that does, keeps every file of the project in every key.
#[test]
fn a_module_named_outside_an_import_stays_an_input_of_every_file() -> TestResult {
    let named_by = [
        (
            TEST_FILES[1],
            "const actual = await vi.importActual('./domain-a');\n",
        ),
        (
            "suite/vitest.config.ts",
            "export default { test: { globalSetup: './domain-a.ts' } };\n",
        ),
    ];
    for (path, source) in named_by {
        let suite = Suite::with_file("vitest", path, source)?;
        let executor = RecordingExecutor::default();
        let first = suite.run(&DOMAINS, &executor)?;
        assert_eq!(first.attributed, [TEST_FILES], "{path}");
        suite.edit(DOMAINS[0], 2)?;
        let ran = suite.run(&DOMAINS, &executor)?;
        let executed: BTreeSet<String> = ran
            .attributed
            .into_iter()
            .chain(ran.plain)
            .flatten()
            .collect();
        assert!(executed.contains(TEST_FILES[1]), "{path}: {executed:?}");
    }
    Ok(())
}

/// Stands in for Vitest: reports every test file as passed unless its source says `FAIL`, writes
/// the JSON report to `--outputFile`, and logs the files of each invocation.
#[cfg(unix)]
const FAKE_VITEST: &str = r#"#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const args = process.argv.slice(2);
const files = args.filter((arg) => arg.endsWith(".test.ts"));
appendFileSync(`${__dirname}/log`, `${files.join(" ")}\n`);
const testResults = files.map((file) => {
  const status = readFileSync(file, "utf8").includes("FAIL") ? "failed" : "passed";
  return { name: resolve(file), status, startTime: 1, endTime: 2, assertionResults: [] };
});
const success = testResults.every((result) => result.status === "passed");
const report = args.find((arg) => arg.startsWith("--outputFile="));
if (report) writeFileSync(report.slice("--outputFile=".length), JSON.stringify({ success, testResults }));
process.exit(success ? 0 : 1);
"#;

#[cfg(unix)]
#[test]
fn receipts_follow_the_json_report_of_a_real_process() -> TestResult {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    let bin = TempDir::new("per-file-bin")?;
    write_file(&bin.0, "vitest", FAKE_VITEST)?;
    let vitest = bin.0.join("vitest");
    fs::set_permissions(&vitest, fs::Permissions::from_mode(0o755))?;
    let [a, b, c] = TEST_FILES;
    let failing = "export const value = 0; // FAIL\n";
    let suite = Suite::with_file(&vitest.display().to_string(), b, failing)?;

    let first = suite.run_with(&DOMAINS, &LocalProcessExecutor)?;
    assert_eq!(first.exit_code, 1, "{first:?}");
    assert_eq!(suite.store.take_recorded(), selections(&[&[a], &[c]]));
    let second = suite.run_with(&DOMAINS, &LocalProcessExecutor)?;
    assert_eq!(second.counts.cached_files, 2);
    assert_eq!(second.exit_code, 1, "{second:?}");

    let log = fs::read_to_string(bin.0.join("log"))?;
    let invocations: Vec<&str> = log.lines().collect();
    assert_eq!(invocations, [TEST_FILES.join(" ").as_str(), b]);
    Ok(())
}
