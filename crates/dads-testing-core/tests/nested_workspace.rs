//! A workspace nested inside its Git repository (`v2/`) plans from workspace-relative paths:
//! changes inside narrow as they would at the repository root, and changes outside do not reach it.
mod planned_repository_support;

use dads_testing_core::graph::{DependencyGraph, ImportKind};
use dads_testing_core::{NativeRequest, Operation, execute_request};
use planned_repository_support::{
    Repository, TestResult, has_issue, module, plan, plan_request, selected, task,
};
use serde_json::{Value, json};
use std::error::Error;
use std::fs;

const PACKAGES: [&str; 3] = ["pkg-a", "pkg-b", "pkg-c"];

/// `pkg-b` depends on `pkg-a`; `pkg-c` stands alone.
fn manifest(mode: &str) -> Value {
    let ids: Vec<String> = PACKAGES.iter().map(|name| format!("{name}:test")).collect();
    let projects: Vec<Value> = PACKAGES
        .iter()
        .map(|name| {
            let dependencies: &[&str] = if *name == "pkg-b" { &["pkg-a"] } else { &[] };
            json!({ "id": name, "root": name, "fallbackDependencies": dependencies })
        })
        .collect();
    let tasks: Vec<Value> = PACKAGES
        .iter()
        .map(|name| {
            let impact = json!({ "mode": mode, "paths": ["package-lock.json", "tsconfig.json"] });
            task(
                &format!("{name}:test"),
                name,
                "test",
                &["--version"],
                impact,
            )
        })
        .collect();
    json!({
        "schemaVersion": 1,
        "workspace": { "root": ".", "fullFallback": { "taskIds": ids } },
        "projects": projects,
        "tasks": tasks
    })
}

fn tsconfig(aliases: &Value) -> Value {
    json!({ "compilerOptions": { "strict": true, "paths": aliases } })
}

fn lockfile(zod_version: &str) -> Value {
    json!({
        "lockfileVersion": 3,
        "packages": {
            "": { "dependencies": { "zod": "*" } },
            "node_modules/zod": { "version": zod_version }
        }
    })
}

/// Commits the workspace at `root` beside an unrelated `v1/` and a same-named `pkg-a/` outside it.
fn repository(name: &str, root: &str, manifest: &Value) -> Result<Repository, Box<dyn Error>> {
    let repository = Repository::new(name)?;
    repository.write("v1/legacy.ts", "export const legacy = 1;\n")?;
    repository.write("pkg-a/src/index.ts", "export const outside = 1;\n")?;
    repository.write_json(&format!("{root}/dads.testing.json"), manifest)?;
    repository.write_json(&format!("{root}/tsconfig.json"), &tsconfig(&json!({})))?;
    repository.write_json(&format!("{root}/package-lock.json"), &lockfile("4.0.0"))?;
    for package in PACKAGES {
        repository.write(&format!("{root}/{package}/src/index.ts"), "export {};\n")?;
    }
    repository.commit("base")?;
    Ok(repository)
}

fn graph() -> DependencyGraph {
    DependencyGraph::new(
        vec![
            module("pkg-a/src/index.ts", &[]),
            module(
                "pkg-b/src/index.ts",
                &[("@acme/a", Some("pkg-a/src/index.ts"), ImportKind::Static)],
            ),
            module("pkg-c/src/index.ts", &[("zod", None, ImportKind::Static)]),
        ],
        Vec::new(),
    )
}

#[test]
fn a_change_inside_the_workspace_selects_only_its_project_and_dependents() -> TestResult {
    for mode in ["project", "reachability"] {
        let repo = repository(&format!("nested-inside-{mode}"), "v2", &manifest(mode))?;
        let workspace = repo.0.join("v2");
        repo.write("v2/pkg-a/src/index.ts", "export const a = 2;\n")?;
        let working_tree = plan(plan_request(&workspace, None, None), Some(graph()))?;
        let head = repo.commit("inside")?;
        let commits = plan(
            plan_request(&workspace, Some("HEAD~1"), Some(&head)),
            Some(graph()),
        )?;
        for plan in [working_tree, commits] {
            assert_eq!(plan.scope.changed_paths, ["pkg-a/src/index.ts"], "{mode}");
            assert_eq!(selected(&plan), ["pkg-a:test", "pkg-b:test"], "{mode}");
            assert!(!plan.scope.full_fallback);
            assert!(!has_issue(&plan, "unknown-changed-path"));
        }
    }
    Ok(())
}

#[test]
fn a_change_outside_the_workspace_selects_nothing_in_it() -> TestResult {
    let repo = repository("nested-outside", "v2", &manifest("project"))?;
    let workspace = repo.0.join("v2");
    repo.write("v1/legacy.ts", "export const legacy = 2;\n")?;
    repo.write("pkg-a/src/index.ts", "export const outside = 2;\n")?;
    repo.write("v1/untracked.ts", "export {};\n")?;
    let outside = plan(plan_request(&workspace, Some("HEAD"), None), None)?;
    assert_eq!(outside.scope.changed_paths, Vec::<String>::new());
    assert_eq!(selected(&outside), Vec::<&str>::new());
    assert!(!outside.scope.full_fallback);

    repo.write("v2/pkg-c/src/index.ts", "export const c = 2;\n")?;
    let head = repo.commit("both")?;
    let both = plan(plan_request(&workspace, Some("HEAD~1"), Some(&head)), None)?;
    assert_eq!(selected(&both), ["pkg-c:test"]);
    assert!(!both.scope.full_fallback);
    assert!(!has_issue(&both, "unknown-changed-path"));
    Ok(())
}

#[test]
fn a_rename_across_the_workspace_root_reports_only_its_inside_half() -> TestResult {
    let repo = repository("nested-rename", "v2", &manifest("project"))?;
    let workspace = repo.0.join("v2");
    repo.git(&["mv", "v1/legacy.ts", "v2/pkg-c/src/legacy.ts"])?;
    let head = repo.commit("move in")?;
    let moved_in = plan(plan_request(&workspace, Some("HEAD~1"), Some(&head)), None)?;
    let moved_out = plan(plan_request(&workspace, Some(&head), Some("HEAD~1")), None)?;
    for plan in [moved_in, moved_out] {
        assert_eq!(plan.scope.changed_paths, ["pkg-c/src/legacy.ts"]);
        assert_eq!(selected(&plan), ["pkg-c:test"]);
    }
    Ok(())
}

#[test]
fn a_user_configured_relative_diff_cannot_hide_a_workspace_change() -> TestResult {
    let repo = repository("nested-relative", "v2", &manifest("project"))?;
    repo.git(&["config", "diff.relative", "true"])?;
    repo.write("v2/pkg-c/src/index.ts", "export const c = 2;\n")?;
    let plan = plan(plan_request(&repo.0.join("v2"), None, None), None)?;
    assert_eq!(selected(&plan), ["pkg-c:test"]);
    Ok(())
}

#[test]
fn opting_into_outside_changes_selects_the_complete_fallback() -> TestResult {
    let mut opted_in = manifest("project");
    opted_in["workspace"]["ignoreOutsideRoot"] = json!(false);
    // A project rooted at "." owns every workspace path, and must still not own these.
    opted_in["projects"][2]["root"] = json!(".");
    let repo = repository("nested-opt-in", "apps/v2", &opted_in)?;
    let workspace = repo.0.join("apps/v2");

    repo.write("pkg-a/src/index.ts", "export const outside = 2;\n")?;
    let tracked = plan(plan_request(&workspace, None, None), None)?;
    assert_eq!(tracked.scope.changed_paths, ["../../pkg-a/src/index.ts"]);
    assert!(tracked.scope.full_fallback);
    assert!(has_issue(&tracked, "unknown-changed-path"));

    repo.git(&["checkout", "-q", "."])?;
    repo.write("v1/untracked.ts", "export {};\n")?;
    let untracked = plan(plan_request(&workspace, None, None), None)?;
    assert_eq!(untracked.scope.changed_paths, ["../../v1/untracked.ts"]);
    assert!(untracked.scope.full_fallback);
    Ok(())
}

#[test]
fn tsconfig_and_lockfile_narrowing_read_their_base_from_inside_the_prefix() -> TestResult {
    let repo = repository("nested-show", "v2", &manifest("reachability"))?;
    let workspace = repo.0.join("v2");
    // Root-level namesakes that would answer a lookup missing the prefix with the wrong contents.
    repo.write("tsconfig.json", "not json")?;
    repo.write("package-lock.json", "not json")?;
    repo.commit("decoys")?;

    let aliases = json!({ "@acme/a": ["pkg-a/src/index.ts"] });
    repo.write_json("v2/tsconfig.json", &tsconfig(&aliases))?;
    let head = repo.commit("alias")?;
    let by_alias = plan(
        plan_request(&workspace, Some("HEAD~1"), Some(&head)),
        Some(graph()),
    )?;
    assert!(has_issue(&by_alias, "tsconfig-paths-narrowed"));
    assert_eq!(selected(&by_alias), ["pkg-b:test"]);
    assert!(!by_alias.scope.full_fallback);

    repo.write_json("v2/package-lock.json", &lockfile("4.1.0"))?;
    let by_package = plan(plan_request(&workspace, None, None), Some(graph()))?;
    assert!(has_issue(&by_package, "lockfile-narrowed"));
    assert_eq!(selected(&by_package), ["pkg-c:test"]);
    assert!(!by_package.scope.full_fallback);
    Ok(())
}

#[test]
fn a_plan_file_goes_stale_on_workspace_content_and_not_on_itself() -> TestResult {
    let repo = repository("nested-plan-file", "v2", &manifest("project"))?;
    let workspace = repo.0.join("v2");
    repo.write("v2/pkg-c/src/index.ts", "export const c = 2;\n")?;
    let planned = plan(plan_request(&workspace, None, None), None)?;
    fs::write(
        workspace.join("plan.json"),
        serde_json::to_string(&planned)?,
    )?;
    let request = || NativeRequest {
        operation: Operation::Run,
        plan_file: Some("plan.json".to_owned()),
        ..plan_request(&workspace, None, None)
    };
    repo.write("v1/legacy.ts", "export const legacy = 2;\n")?;
    let fresh = execute_request(request());
    assert!(fresh.ok, "{fresh:?}");

    // The same file stays dirty; only its contents move on.
    repo.write("v2/pkg-c/src/index.ts", "export const c = 3;\n")?;
    let stale = execute_request(request());
    assert!(!stale.ok, "{stale:?}");
    Ok(())
}
