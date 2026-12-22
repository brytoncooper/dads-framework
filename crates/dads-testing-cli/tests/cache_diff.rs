//! `cache-diff` through the shipped binary: real commits, the real dependency graph, and exactly
//! the components and entries that account for a changed receipt key.

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

#[allow(dead_code)]
mod workspace;

use serde_json::{Value, json};
use std::fs;
use std::process::Command;
use workspace::TemporaryWorkspace;

fn manifest() -> Value {
    let task = |id: &str, project: &str| {
        json!({
            "id": id, "project": project, "kind": "test",
            "execution": { "executable": "true", "args": ["--once"], "env": { "MODE": "ci" } },
            "dependsOn": [], "impact": { "mode": "reachability", "paths": [] }
        })
    };
    json!({
        "schemaVersion": 1,
        "workspace": {
            "root": ".",
            "fullFallback": { "taskIds": ["app:test", "other:test"] },
            "boundaries": { "depConstraints": [] }
        },
        "projects": [
            { "id": "app", "root": "app", "fallbackDependencies": [] },
            { "id": "lib", "root": "packages/lib", "fallbackDependencies": [] },
            { "id": "linked", "root": "packages/linked", "fallbackDependencies": [] },
            { "id": "other", "root": "packages/other", "fallbackDependencies": [] }
        ],
        "tasks": [task("app:test", "app"), task("other:test", "other")]
    })
}

fn alias_config() -> Value {
    json!({ "compilerOptions": { "strict": true, "paths": {
        "@acme/lib": ["./packages/lib/src/index.ts"],
        "@acme/other": ["./packages/other/src/index.ts"]
    } } })
}

fn lockfile() -> Value {
    json!({
        "name": "acme", "lockfileVersion": 3, "packages": {
            "": { "name": "acme" },
            "node_modules/@acme/linked": { "resolved": "packages/linked", "link": true },
            "packages/linked": { "name": "@acme/linked", "version": "0.0.0" },
            "node_modules/left": { "version": "1.0.0", "dependencies": { "deep": "^1.0.0" } },
            "node_modules/deep": { "version": "1.0.0" },
            "node_modules/unrelated": { "version": "1.0.0" }
        }
    })
}

/// `app` reaches `lib` through a tsconfig alias and `linked` through an installed workspace link.
fn committed_workspace(label: &str) -> TemporaryWorkspace {
    let workspace = TemporaryWorkspace::create(label, &manifest());
    workspace.write(".gitignore", "node_modules/\n");
    workspace.write(
        "package.json",
        "{ \"name\": \"acme\", \"private\": true }\n",
    );
    workspace.write(
        "app/index.ts",
        "import { lib } from '@acme/lib';\nimport { linked } from '@acme/linked';\nimport left from 'left';\nexport const app = [lib, linked, left];\n",
    );
    workspace.write("packages/lib/src/index.ts", "export const lib = 1;\n");
    workspace.write("packages/linked/index.ts", "export const linked = 1;\n");
    workspace.write(
        "packages/linked/package.json",
        "{ \"name\": \"@acme/linked\", \"main\": \"./index.ts\" }\n",
    );
    workspace.write("packages/other/src/index.ts", "export const other = 1;\n");
    workspace.write(
        "tsconfig.json",
        "{ \"extends\": \"./tsconfig.paths.json\" }\n",
    );
    workspace.write("tsconfig.paths.json", &alias_config().to_string());
    workspace.write("package-lock.json", &lockfile().to_string());
    workspace.write("node_modules/left/index.js", "module.exports = 1;\n");
    workspace.write("node_modules/left/package.json", "{ \"name\": \"left\" }\n");
    link_workspace_package(&workspace);
    commit(&workspace);
    workspace
}

fn link_workspace_package(workspace: &TemporaryWorkspace) {
    let scope = workspace.0.join("node_modules/@acme");
    fs::create_dir_all(&scope).expect("the scope directory must be creatable");
    #[cfg(unix)]
    std::os::unix::fs::symlink("../../packages/linked", scope.join("linked"))
        .expect("the workspace link must be creatable");
    #[cfg(windows)]
    std::os::windows::fs::symlink_dir("..\\..\\packages\\linked", scope.join("linked"))
        .expect("the workspace link must be creatable");
}

fn commit(workspace: &TemporaryWorkspace) {
    workspace.git(&["add", "--all"]);
    workspace.git(&["commit", "--quiet", "--message", "next"]);
}

fn git_output(workspace: &TemporaryWorkspace, arguments: &[&str]) -> String {
    let output = Command::new("git")
        .args(arguments)
        .current_dir(&workspace.0)
        .output()
        .expect("git must start");
    String::from_utf8(output.stdout).expect("git output must be UTF-8")
}

fn request_cache_diff(workspace: &TemporaryWorkspace, selection: &Value) -> Value {
    let mut request = json!({
        "schemaVersion": 1,
        "operation": "cache-diff",
        "workspaceRoot": workspace.0.to_string_lossy(),
        "taskIds": ["app:test"],
    });
    for (name, value) in selection.as_object().expect("a selection is an object") {
        request[name] = value.clone();
    }
    workspace.send_request(request)
}

fn cache_diff(workspace: &TemporaryWorkspace, selection: &Value) -> Value {
    let response = request_cache_diff(workspace, selection);
    assert_eq!(response["ok"], true, "{response}");
    assert_eq!(response["result"]["operation"], "cache-diff");
    let diff = response["result"]["cacheDiff"].clone();
    assert_eq!(diff["base"]["cacheable"], true, "{diff}");
    assert_eq!(diff["head"]["cacheable"], true, "{diff}");
    diff
}

/// Every differing entry as `component: change name`.
fn differences(diff: &Value) -> Vec<String> {
    let components = diff["components"].as_array().expect("components");
    components
        .iter()
        .flat_map(|component| {
            let entries = component["entries"].as_array().expect("entries");
            entries.iter().map(|entry| {
                format!(
                    "{}: {} {}",
                    component["component"].as_str().unwrap_or_default(),
                    entry["change"].as_str().unwrap_or_default(),
                    entry["name"].as_str().unwrap_or_default()
                )
            })
        })
        .collect()
}

#[test]
fn the_changed_components_between_two_commits_are_named_exactly() {
    let workspace = committed_workspace("cache-diff-commits");
    let mut edited_manifest = manifest();
    edited_manifest["tasks"][0]["execution"]["env"]["MODE"] = json!("local");
    edited_manifest["tasks"][1]["execution"]["args"] = json!(["--twice"]);
    workspace.write("dads.testing.json", &edited_manifest.to_string());
    let mut edited_aliases = alias_config();
    edited_aliases["compilerOptions"]["strict"] = json!(false);
    edited_aliases["compilerOptions"]["paths"]["@acme/new"] = json!(["./packages/other/src"]);
    workspace.write("tsconfig.paths.json", &edited_aliases.to_string());
    let mut edited_lockfile = lockfile();
    edited_lockfile["packages"]["node_modules/deep"]["version"] = json!("1.2.0");
    edited_lockfile["packages"]["node_modules/unrelated"]["version"] = json!("2.0.0");
    workspace.write("package-lock.json", &edited_lockfile.to_string());
    workspace.write("packages/lib/src/index.ts", "export const lib = 2;\n");
    workspace.write("packages/other/src/index.ts", "export const other = 2;\n");
    commit(&workspace);

    let diff = cache_diff(&workspace, &json!({ "base": "HEAD~1", "head": "HEAD" }));

    assert_eq!(diff["identical"], false);
    assert_ne!(diff["base"]["key"], diff["head"]["key"]);
    assert_eq!(
        diff["head"]["commit"].as_str(),
        Some(git_output(&workspace, &["rev-parse", "HEAD"]).trim())
    );
    assert_eq!(
        differences(&diff),
        [
            "env: changed MODE",
            "manifestSlice: changed task.execution.env",
            "tsconfigOptions: changed tsconfig.paths.json#compilerOptions.strict",
            "lockfilePackages: changed node_modules/deep",
            "sourceFiles: changed packages/lib/src/index.ts",
        ],
        "{diff:#}"
    );
    let package = &diff["components"][3]["entries"][0];
    assert_eq!(package["baseValue"], "1.0.0");
    assert_eq!(package["headValue"], "1.2.0");
}

#[test]
fn commits_that_differ_only_outside_the_task_have_identical_keys() {
    let workspace = committed_workspace("cache-diff-identical");
    let mut edited_manifest = manifest();
    edited_manifest["workspace"]["boundaries"]["depConstraints"] =
        json!([{ "sourceTag": "*", "notDependOnLibsWithTags": ["legacy"] }]);
    edited_manifest["tasks"][1]["execution"]["env"]["MODE"] = json!("local");
    workspace.write("dads.testing.json", &edited_manifest.to_string());
    let mut edited_aliases = alias_config();
    edited_aliases["compilerOptions"]["paths"]["@acme/new"] = json!(["./packages/other/src"]);
    workspace.write("tsconfig.paths.json", &edited_aliases.to_string());
    let mut edited_lockfile = lockfile();
    edited_lockfile["packages"]["node_modules/unrelated"]["version"] = json!("2.0.0");
    workspace.write("package-lock.json", &edited_lockfile.to_string());
    commit(&workspace);

    let diff = cache_diff(&workspace, &json!({ "base": "HEAD~1", "head": "HEAD" }));

    assert_eq!(diff["identical"], true, "{diff:#}");
    assert_eq!(diff["components"], json!([]));
}

/// A clean working tree is the commit it was checked out from, so any difference here would be an
/// artifact of how the commit is materialized.
#[test]
fn a_clean_working_tree_matches_its_commit_and_an_edit_is_pinpointed() {
    let workspace = committed_workspace("cache-diff-worktree");

    let clean = cache_diff(&workspace, &json!({ "base": "HEAD" }));
    assert_eq!(clean["identical"], true, "{clean:#}");
    assert!(clean["head"].get("commit").is_none());

    workspace.write("packages/linked/index.ts", "export const linked = 2;\n");
    workspace.write("app/untracked.ts", "export const untracked = 1;\n");
    let edited = cache_diff(&workspace, &json!({ "base": "HEAD" }));
    assert_eq!(
        differences(&edited),
        [
            "sourceFiles: added app/untracked.ts",
            "sourceFiles: changed packages/linked/index.ts",
        ],
        "{edited:#}"
    );
}

#[test]
fn the_reported_key_is_the_key_a_cached_run_records() {
    let workspace = committed_workspace("cache-diff-run-key");
    let receipts = workspace.0.join(".git/receipts-under-test");
    let run = workspace.send_request(json!({
        "schemaVersion": 1, "operation": "run",
        "workspaceRoot": workspace.0.to_string_lossy(),
        "only": true, "taskIds": ["app:test"],
        "cache": true, "cacheDir": receipts.to_string_lossy(),
    }));
    assert_eq!(run["ok"], true, "{run}");

    let diff = cache_diff(&workspace, &json!({ "base": "HEAD" }));

    let key = diff["head"]["key"].as_str().expect("a key");
    assert!(
        recorded_file_names(&receipts)
            .iter()
            .any(|name| name.contains(key)),
        "no receipt named {key}"
    );
}

fn recorded_file_names(directory: &std::path::Path) -> Vec<String> {
    let mut names = Vec::new();
    for entry in fs::read_dir(directory).expect("the receipts must be readable") {
        let path = entry.expect("a readable entry").path();
        if path.is_dir() {
            names.extend(recorded_file_names(&path));
        } else {
            names.push(path.to_string_lossy().into_owned());
        }
    }
    names
}

#[test]
fn comparing_commits_leaves_the_repository_untouched() {
    let workspace = committed_workspace("cache-diff-readonly");
    workspace.write("packages/lib/src/index.ts", "export const lib = 3;\n");
    workspace.git(&["add", "packages/lib/src/index.ts"]);
    workspace.write("packages/lib/src/index.ts", "export const lib = 4;\n");
    let observe = || {
        [
            git_output(&workspace, &["status", "--porcelain"]),
            git_output(&workspace, &["ls-files", "--stage"]),
            git_output(&workspace, &["worktree", "list"]),
            git_output(&workspace, &["for-each-ref"]),
            git_output(&workspace, &["config", "--local", "--list"]),
        ]
    };
    let before = observe();

    cache_diff(&workspace, &json!({ "base": "HEAD", "head": "HEAD" }));

    assert_eq!(before, observe());
}

#[test]
fn a_request_that_names_nothing_to_compare_is_refused() {
    let workspace = committed_workspace("cache-diff-refusals");
    for (selection, expected) in [
        (json!({}), "requires --base"),
        (
            json!({ "base": "HEAD", "taskIds": [] }),
            "exactly one --task",
        ),
        (
            json!({ "base": "HEAD", "taskIds": ["app:test", "other:test"] }),
            "exactly one --task",
        ),
        (json!({ "base": "HEAD", "all": true }), "cannot be combined"),
        (
            json!({ "base": "no-such-ref" }),
            "Cannot resolve no-such-ref",
        ),
        (json!({ "base": "--help" }), "Cannot resolve --help"),
        (
            json!({ "base": "HEAD", "taskIds": ["app:missing"] }),
            "Cannot plan app:missing at HEAD",
        ),
    ] {
        let response = request_cache_diff(&workspace, &selection);
        assert_eq!(response["ok"], false, "{selection}: {response}");
        let error = response["error"].as_str().unwrap_or_default();
        assert!(error.contains(expected), "{selection}: {error}");
    }
}
