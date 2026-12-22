//! An edit confined to `workspace.boundaries` reruns the tasks that check boundaries and nothing
//! else. Any other manifest edit, and any side that cannot be read, keeps the complete fallback.
mod planned_repository_support;

use dads_testing_core::graph::{DependencyGraph, ImportKind};
use dads_testing_core::{PlanResult, TaskCause};
use planned_repository_support::{
    Repository, TestResult, has_issue, module, plan, plan_request, selected, task,
};
use serde_json::{Value, json};
use std::error::Error;

const MANIFEST: &str = "dads.testing.json";

fn manifest() -> Value {
    let project = json!({ "mode": "project", "paths": [] });
    let reachability = json!({ "mode": "reachability", "paths": [] });
    let tasks = json!([
        task("web:test", "web", "test", &["vitest"], reachability),
        task("web:lint", "web", "lint", &["eslint"], project.clone()),
        task("web:build", "web", "build", &["tsc"], project.clone()),
        task(
            "web:walls",
            "web",
            "custom",
            &["dad-test", "check-boundaries"],
            project.clone()
        ),
        task(
            "web:boundary-lint",
            "web",
            "lint",
            &["lint.mjs"],
            project.clone()
        ),
        task(
            "boundary-kit:test",
            "boundary-kit",
            "test",
            &["vitest"],
            project
        ),
    ]);
    let ids: Vec<Value> = tasks
        .as_array()
        .into_iter()
        .flatten()
        .map(|task| task["id"].clone())
        .collect();
    json!({
        "schemaVersion": 1,
        "workspace": {
            "root": ".",
            "fullFallback": { "taskIds": ids },
            "boundaries": { "depConstraints": [{ "sourceTag": "a", "onlyDependOnLibsWithTags": ["a"] }] }
        },
        "projects": [
            { "id": "web", "root": "web", "fallbackDependencies": [] },
            { "id": "boundary-kit", "root": "boundary-kit", "fallbackDependencies": [] }
        ],
        "tasks": tasks
    })
}

fn with_other_boundaries(mut manifest: Value) -> Value {
    manifest["workspace"]["boundaries"] = json!({ "allow": ["@acme/shared"] });
    manifest
}

fn repository(name: &str, prefix: &str, base: &str) -> Result<Repository, Box<dyn Error>> {
    let repository = Repository::new(name)?;
    repository.write(&format!("{prefix}{MANIFEST}"), base)?;
    repository.write(&format!("{prefix}web/index.ts"), "export {};\n")?;
    repository.commit("base")?;
    Ok(repository)
}

/// Plans `edited` over a committed `base`, both as a working-tree edit and between two commits.
fn plans_of_edit(
    name: &str,
    base: &str,
    edited: &Value,
) -> Result<[PlanResult; 2], Box<dyn Error>> {
    let repo = repository(name, "", base)?;
    repo.write_json(MANIFEST, edited)?;
    let working_tree = plan(plan_request(&repo.0, None, None), None)?;
    let head = repo.commit("edit")?;
    let commits = plan(plan_request(&repo.0, Some("HEAD~1"), Some(&head)), None)?;
    Ok([working_tree, commits])
}

/// `web/index.ts` beside the manifest, which it reads from disk when `web_reads_manifest`.
fn graph(web_reads_manifest: bool) -> DependencyGraph {
    let read = [("fs:manifest", Some(MANIFEST), ImportKind::FileRead)];
    let web_imports: &[_] = if web_reads_manifest { &read } else { &[] };
    DependencyGraph::new(
        vec![
            module("web/index.ts", web_imports),
            module("boundary-kit/index.ts", &[]),
            module(MANIFEST, &[]),
        ],
        Vec::new(),
    )
}

fn assert_only_boundary_tasks(plan: &PlanResult) {
    assert_eq!(selected(plan), ["web:walls", "web:boundary-lint"]);
    assert!(!plan.scope.full_fallback);
    assert!(has_issue(plan, "boundaries-config-narrowed"));
    assert!(!has_issue(plan, "unknown-changed-path"));
}

#[test]
fn a_boundaries_only_edit_selects_only_boundary_checking_tasks() -> TestResult {
    let base = manifest().to_string();
    let plans = plans_of_edit("walls-only", &base, &with_other_boundaries(manifest()))?;
    for plan in &plans {
        assert_only_boundary_tasks(plan);
        for task in plan.tasks.iter().filter(|task| task.decision == "run") {
            assert_eq!(task.reason, "changed-file-input");
            assert!(matches!(
                task.causes.as_slice(),
                [TaskCause::ChangedPath { path }] if path == MANIFEST
            ));
        }
    }
    Ok(())
}

#[test]
fn removing_the_whole_block_is_still_a_boundaries_only_edit() -> TestResult {
    let mut removed = manifest();
    removed["workspace"]
        .as_object_mut()
        .ok_or("workspace is an object")?
        .remove("boundaries");
    for plan in &plans_of_edit("walls-removed", &manifest().to_string(), &removed)? {
        assert_only_boundary_tasks(plan);
    }
    Ok(())
}

#[test]
fn an_edit_outside_the_block_keeps_the_complete_fallback() -> TestResult {
    let mut ignores = with_other_boundaries(manifest());
    ignores["workspace"]["ignorePaths"] = json!(["docs/**"]);
    let mut arguments = with_other_boundaries(manifest());
    arguments["tasks"][0]["execution"]["args"] = json!(["vitest", "run"]);
    let mut tags = manifest();
    tags["projects"][0]["tags"] = json!(["a"]);
    for (name, edited) in [("ignores", ignores), ("args", arguments), ("tags", tags)] {
        let name = format!("walls-outside-{name}");
        for plan in &plans_of_edit(&name, &manifest().to_string(), &edited)? {
            assert!(plan.scope.full_fallback, "{name}");
            assert_eq!(selected(plan).len(), 6, "{name}");
            assert!(!has_issue(plan, "boundaries-config-narrowed"));
        }
    }
    Ok(())
}

#[test]
fn an_unreadable_base_keeps_the_complete_fallback() -> TestResult {
    for plan in &plans_of_edit("walls-bad-base", "{ not json", &manifest())? {
        assert!(plan.scope.full_fallback);
    }

    let repo = Repository::new("walls-no-base")?;
    repo.write("web/index.ts", "export {};\n")?;
    repo.commit("base")?;
    repo.write_json(MANIFEST, &manifest())?;
    let created = plan(plan_request(&repo.0, None, None), None)?;
    assert!(created.scope.full_fallback);
    Ok(())
}

#[test]
fn other_changes_beside_the_edit_are_planned_as_usual() -> TestResult {
    let repo = repository("walls-beside", "", &manifest().to_string())?;
    repo.write_json(MANIFEST, &with_other_boundaries(manifest()))?;
    repo.write("boundary-kit/index.ts", "export {};\n")?;
    let owned = plan(plan_request(&repo.0, None, None), Some(graph(false)))?;
    assert_eq!(
        selected(&owned),
        ["web:walls", "web:boundary-lint", "boundary-kit:test"]
    );

    repo.write("unowned.txt", "x")?;
    let unowned = plan(plan_request(&repo.0, None, None), Some(graph(false)))?;
    assert!(unowned.scope.full_fallback);
    Ok(())
}

#[test]
fn tasks_that_provably_read_the_manifest_still_run() -> TestResult {
    let mut declared = manifest();
    declared["tasks"][1]["impact"]["paths"] = json!([MANIFEST]);
    declared["tasks"][1]["impact"]["mode"] = json!("changed-files");
    let repo = repository("walls-readers", "", &declared.to_string())?;
    repo.write_json(MANIFEST, &with_other_boundaries(declared))?;
    let by_declaration = plan(plan_request(&repo.0, None, None), None)?;
    assert_eq!(
        selected(&by_declaration),
        ["web:lint", "web:walls", "web:boundary-lint"]
    );

    let by_graph = plan(plan_request(&repo.0, None, None), Some(graph(true)))?;
    assert!(selected(&by_graph).contains(&"web:test"));
    assert!(!by_graph.scope.full_fallback);
    Ok(())
}

#[test]
fn a_renamed_manifest_in_a_nested_workspace_narrows_too() -> TestResult {
    let repo = Repository::new("walls-nested")?;
    repo.write_json("v2/config/testing.json", &manifest())?;
    repo.commit("base")?;
    repo.write_json("v2/config/testing.json", &with_other_boundaries(manifest()))?;
    let mut request = plan_request(&repo.0.join("v2"), None, None);
    request.manifest_path = Some("./config/testing.json".to_owned());
    assert_only_boundary_tasks(&plan(request, None)?);
    Ok(())
}
