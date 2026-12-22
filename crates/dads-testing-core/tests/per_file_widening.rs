//! An uncertainty widens only the test files that can observe it. Whenever that bound cannot be
//! proven, the whole task widens and names no files.

#[allow(dead_code)]
mod planned_repository_support;

use dads_testing_core::TaskDecision;
use dads_testing_core::graph::{
    ChangedModuleEvidence, DependencyGraph, GraphUncertainty, GraphUncertaintyScope, ImportKind,
    ModuleNode,
};
use planned_repository_support::{Repository, TestResult, module, plan, plan_request};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::error::Error;

const DOMAINS: [&str; 3] = ["a", "b", "c"];

fn test_file(domain: &str) -> String {
    format!("suite/test-{domain}.test.ts")
}

fn domain_file(domain: &str) -> String {
    format!("suite/domain-{domain}.ts")
}

fn manifest() -> Value {
    json!({
        "schemaVersion": 1,
        "workspace": { "root": ".", "fullFallback": { "taskIds": ["suite:test"] } },
        "projects": [
            { "id": "suite", "root": "suite", "fallbackDependencies": [] },
            { "id": "lib", "root": "lib", "fallbackDependencies": [] }
        ],
        "tasks": [{
            "id": "suite:test",
            "project": "suite",
            "kind": "test",
            "execution": {
                "executable": "vitest",
                "args": ["run"],
                "fileNarrowing": { "suffixes": [".test.ts"], "setupFiles": ["suite/setup.ts"] }
            },
            "dependsOn": [],
            "impact": { "mode": "reachability", "paths": [] }
        }]
    })
}

/// Three test files that each import their own domain module; `suite/domain-c.ts` uses `lib`.
fn modules() -> Vec<ModuleNode> {
    let mut nodes = vec![
        module("suite/setup.ts", &[]),
        module("lib/index.ts", &[]),
        module(
            "suite/domain-c.ts",
            &[("../lib/index", Some("lib/index.ts"), ImportKind::Static)],
        ),
    ];
    for domain in DOMAINS {
        let target = domain_file(domain);
        nodes.push(module(
            &test_file(domain),
            &[("./domain", Some(target.as_str()), ImportKind::Static)],
        ));
        if domain != "c" {
            nodes.push(module(&target, &[]));
        }
    }
    nodes
}

struct Suite {
    repository: Repository,
    base: String,
}

impl Suite {
    fn new(name: &str, manifest: &Value) -> Result<Self, Box<dyn Error>> {
        let repository = Repository::new(name)?;
        repository.write_json("dads.testing.json", manifest)?;
        for node in modules() {
            repository.write(&node.path, "export const value = 1;\n")?;
        }
        let base = repository.commit("base")?;
        Ok(Self { repository, base })
    }

    fn plan_changes(
        &self,
        changed: &[&str],
        graph: Option<DependencyGraph>,
    ) -> Result<TaskDecision, Box<dyn Error>> {
        for path in changed {
            self.repository.write(path, "export const value = 2;\n")?;
        }
        let head = self.repository.commit("change")?;
        let request = plan_request(&self.repository.0, Some(&self.base), Some(&head));
        let mut plan = plan(request, graph)?;
        plan.tasks.pop().ok_or_else(|| "missing task".into())
    }
}

fn evidence(path: &str, every_hunk_is_attributed: bool) -> ChangedModuleEvidence {
    ChangedModuleEvidence {
        path: path.to_owned(),
        changed_exports: BTreeSet::from(["value".to_owned()]),
        every_hunk_is_attributed,
        semantic_change: true,
        type_only_change: false,
        module_eval_changed: false,
        changed_type_exports: None,
    }
}

fn graph(nodes: Vec<ModuleNode>, changes: Vec<ChangedModuleEvidence>) -> DependencyGraph {
    DependencyGraph::new(nodes, Vec::new()).with_changed_module_evidence(changes)
}

fn assert_runs_whole(decision: &TaskDecision) {
    assert_eq!(decision.decision, "run", "{decision:?}");
    assert!(decision.selected_files.is_empty(), "{decision:?}");
    assert!(decision.certain_files.is_empty(), "{decision:?}");
    assert!(decision.widened_files.is_empty(), "{decision:?}");
}

#[test]
fn an_uncertainty_widens_only_the_test_files_that_reach_it() -> TestResult {
    let suite = Suite::new("widen-one", &manifest())?;
    let changed = domain_file("a");
    let decision = suite.plan_changes(
        &[&changed],
        Some(graph(modules(), vec![evidence(&changed, false)])),
    )?;
    assert!(decision.widened, "{decision:?}");
    assert_eq!(decision.widened_files, [test_file("a")]);
    assert_eq!(decision.selected_files, [test_file("a")]);
    assert!(decision.certain_files.is_empty(), "{decision:?}");

    let wire = serde_json::to_value(&decision)?;
    assert_eq!(wire["widenedFiles"], json!([test_file("a")]));
    assert_eq!(wire.get("certainFiles"), None, "omitted when empty");
    Ok(())
}

#[test]
fn an_import_that_cannot_be_attributed_widens_only_its_own_test_file() -> TestResult {
    let suite = Suite::new("widen-ambiguous", &manifest())?;
    let changed = domain_file("a");
    let mut nodes = modules();
    for import in nodes.iter_mut().flat_map(|node| &mut node.imports) {
        import.namespace_import = true;
    }
    let decision = suite.plan_changes(
        &[&changed],
        Some(graph(nodes, vec![evidence(&changed, true)])),
    )?;
    assert_eq!(decision.widened_files, [test_file("a")], "{decision:?}");
    assert_eq!(decision.selected_files, [test_file("a")]);
    Ok(())
}

#[test]
fn a_proven_change_and_an_uncertainty_are_told_apart() -> TestResult {
    let suite = Suite::new("widen-split", &manifest())?;
    let (uncertain, clean) = (domain_file("a"), domain_file("b"));
    let decision = suite.plan_changes(
        &[&uncertain, &clean],
        Some(graph(
            modules(),
            vec![evidence(&uncertain, false), evidence(&clean, true)],
        )),
    )?;
    assert!(decision.widened, "{decision:?}");
    assert_eq!(decision.certain_files, [test_file("b")]);
    assert_eq!(decision.widened_files, [test_file("a")]);
    assert_eq!(decision.selected_files, [test_file("a"), test_file("b")]);
    Ok(())
}

#[test]
fn a_proven_change_alone_widens_nothing() -> TestResult {
    let suite = Suite::new("widen-none", &manifest())?;
    let clean = domain_file("b");
    let decision = suite.plan_changes(
        &[&clean],
        Some(graph(modules(), vec![evidence(&clean, true)])),
    )?;
    assert!(!decision.widened, "{decision:?}");
    assert_eq!(decision.certain_files, [test_file("b")]);
    assert_eq!(decision.selected_files, [test_file("b")]);
    assert!(decision.widened_files.is_empty(), "{decision:?}");
    Ok(())
}

#[test]
fn an_uncertainty_in_an_imported_project_is_followed_to_its_importers() -> TestResult {
    let suite = Suite::new("widen-cross-project", &manifest())?;
    let decision = suite.plan_changes(
        &["lib/index.ts"],
        Some(graph(modules(), vec![evidence("lib/index.ts", false)])),
    )?;
    assert_eq!(decision.widened_files, [test_file("c")], "{decision:?}");
    assert_eq!(decision.selected_files, [test_file("c")]);
    Ok(())
}

#[test]
fn a_declared_dependency_nothing_imports_widens_the_whole_task() -> TestResult {
    let mut declared = manifest();
    declared["projects"][0]["fallbackDependencies"] = json!(["lib"]);
    let suite = Suite::new("widen-declared-only", &declared)?;
    let mut nodes = modules();
    nodes.retain(|node| node.path != domain_file("c"));
    nodes.push(module(&domain_file("c"), &[]));
    let decision = suite.plan_changes(
        &["lib/index.ts"],
        Some(graph(nodes, vec![evidence("lib/index.ts", false)])),
    )?;
    assert_runs_whole(&decision);
    assert!(decision.widened, "{decision:?}");
    Ok(())
}

#[test]
fn a_touched_setup_file_runs_the_whole_task() -> TestResult {
    let suite = Suite::new("widen-setup", &manifest())?;
    let decision = suite.plan_changes(
        &["suite/setup.ts"],
        Some(graph(modules(), vec![evidence("suite/setup.ts", false)])),
    )?;
    assert_runs_whole(&decision);
    Ok(())
}

#[test]
fn a_missing_graph_runs_the_whole_task() -> TestResult {
    let suite = Suite::new("widen-no-graph", &manifest())?;
    let decision = suite.plan_changes(&[&domain_file("a")], None)?;
    assert_runs_whole(&decision);
    Ok(())
}

#[test]
fn an_uncertainty_outside_the_graph_widens_the_whole_task() -> TestResult {
    let suite = Suite::new("widen-unindexed", &manifest())?;
    let changed = "suite/generated.ts";
    let uncertain = DependencyGraph::new(
        modules(),
        vec![GraphUncertainty {
            code: "javascript-parse-failed".to_owned(),
            path: changed.to_owned(),
            message: "cannot parse".to_owned(),
            scope: GraphUncertaintyScope::ReachedModule,
            location: None,
        }],
    );
    let decision = suite.plan_changes(&[changed], Some(uncertain))?;
    assert_runs_whole(&decision);
    assert!(decision.widened, "{decision:?}");
    Ok(())
}

#[test]
fn a_test_file_the_graph_does_not_know_widens_the_whole_task() -> TestResult {
    let suite = Suite::new("widen-unknown-test", &manifest())?;
    let changed = domain_file("a");
    let mut nodes = modules();
    nodes.retain(|node| node.path != test_file("c"));
    let decision = suite.plan_changes(
        &[&changed],
        Some(graph(nodes, vec![evidence(&changed, false)])),
    )?;
    assert_runs_whole(&decision);
    assert!(decision.widened, "{decision:?}");
    Ok(())
}
