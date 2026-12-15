//! Declarative discovery never parses manifests that Git ignores: an untracked scratch folder
//! (agent artifacts, a local clone) holding malformed or duplicate `project.json` /
//! `package.json` files must not break `expand-manifest` or `plan`, while tracked and new
//! unignored manifests stay discovered.
use dads_testing_core::{NativeRequest, Operation, PROTOCOL_SCHEMA_VERSION, execute_request};
use std::collections::BTreeSet;
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn git(dir: &Path, args: &[&str]) -> Result<(), Box<dyn Error>> {
    let status = Command::new("git").args(args).current_dir(dir).status()?;
    assert!(status.success(), "git {args:?} failed");
    Ok(())
}

fn write(dir: &Path, rel: &str, contents: &str) -> Result<(), Box<dyn Error>> {
    let path = dir.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, contents)?;
    Ok(())
}

fn temp_dir(name: &str) -> Result<PathBuf, Box<dyn Error>> {
    let dir = std::env::temp_dir().join(format!(
        "dads-testing-discover-gitignore-{name}-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

const MANIFEST: &str = r#"{
  "schemaVersion": 1,
  "workspace": {
    "root": ".",
    "discover": {
      "projectFiles": ["**/project.json", "**/package.json"],
      "targetTemplates": [
        {
          "target": "test",
          "kind": "test",
          "when": {"hasTarget": "test"},
          "execution": {"executable": "node", "args": ["--test"], "cwd": "{projectRoot}"},
          "impact": {"mode": "project"}
        }
      ]
    }
  }
}"#;

const VALID_ALPHA: &str = r#"{"name": "alpha", "targets": {"test": {}}}"#;

/// Writes the workspace plus every kind of ignored scratch manifest. With `ignore_rules` false,
/// the same scratch files exist but nothing ignores them (the negative control).
fn make_repo(name: &str, ignore_rules: bool) -> Result<PathBuf, Box<dyn Error>> {
    let dir = temp_dir(name)?;
    git(&dir, &["init", "-q"])?;
    git(&dir, &["config", "user.email", "test@example.com"])?;
    git(&dir, &["config", "user.name", "Test"])?;
    write(&dir, "dads.testing.json", MANIFEST)?;
    write(&dir, "libs/alpha/project.json", VALID_ALPHA)?;
    // Tracked manifest inside an ignored folder: force-added, so it must stay discovered.
    write(
        &dir,
        "libs/scratch/forced/project.json",
        r#"{"name": "forced", "targets": {"test": {}}}"#,
    )?;
    if ignore_rules {
        write(&dir, ".gitignore", ".task-artifacts/\nlibs/scratch/\n")?;
        write(&dir, ".git/info/exclude", "libs/local-only/\n")?;
        write(&dir, "libs/nested/.gitignore", "wip/\n")?;
    }
    git(&dir, &["add", "."])?;
    git(&dir, &["add", "-f", "libs/scratch/forced/project.json"])?;
    git(&dir, &["commit", "-q", "-m", "init"])?;

    // A brand-new, untracked, unignored project must be discovered.
    write(
        &dir,
        "libs/fresh/project.json",
        r#"{"name": "fresh", "targets": {"test": {}}}"#,
    )?;
    // Ignored scratch: malformed JSON and duplicates of real projects.
    write(
        &dir,
        ".task-artifacts/run-1/hmi-vscode/project.json",
        "{ not json",
    )?;
    write(
        &dir,
        ".task-artifacts/run-1/hmi-vscode/package.json",
        "{ \"name\": ",
    )?;
    write(
        &dir,
        ".task-artifacts/run-1/hmi-vscode/libs/alpha/project.json",
        VALID_ALPHA,
    )?;
    write(&dir, "libs/scratch/broken/project.json", "[1, 2")?;
    write(&dir, "libs/scratch/alpha-copy/project.json", VALID_ALPHA)?;
    write(&dir, "libs/local-only/project.json", "{ local")?;
    write(&dir, "libs/nested/wip/package.json", "not json at all")?;
    Ok(dir)
}

fn request(dir: &Path, operation: Operation) -> NativeRequest {
    NativeRequest {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        operation,
        workspace_root: dir.display().to_string(),
        all: true,
        ..NativeRequest::default()
    }
}

fn project_ids(dir: &Path) -> Result<BTreeSet<String>, Box<dyn Error>> {
    let resp = execute_request(request(dir, Operation::ExpandManifest));
    assert!(resp.ok, "{resp:?}");
    let expanded = resp
        .result
        .and_then(|result| result.manifest)
        .ok_or("missing expanded manifest")?;
    let projects = expanded["projects"].as_array().ok_or("projects array")?;
    Ok(projects
        .iter()
        .filter_map(|project| project["id"].as_str().map(str::to_owned))
        .collect())
}

#[test]
fn gitignored_scratch_manifests_never_break_expand_or_plan() -> Result<(), Box<dyn Error>> {
    let dir = make_repo("ignored", true)?;

    let expected: BTreeSet<String> = ["alpha", "forced", "fresh"]
        .into_iter()
        .map(str::to_owned)
        .collect();
    assert_eq!(project_ids(&dir)?, expected);

    let plan = execute_request(request(&dir, Operation::Plan));
    assert!(plan.ok, "{plan:?}");
    assert_eq!(plan.result.ok_or("plan result")?.plan.counts.run, 3);

    let changed = execute_request(NativeRequest {
        all: false,
        base: Some("HEAD".to_owned()),
        ..request(&dir, Operation::Plan)
    });
    assert!(changed.ok, "{changed:?}");

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn the_same_scratch_manifests_fail_expansion_when_nothing_ignores_them()
-> Result<(), Box<dyn Error>> {
    let dir = make_repo("unignored", false)?;
    let resp = execute_request(request(&dir, Operation::ExpandManifest));
    assert!(!resp.ok, "negative control expanded unexpectedly: {resp:?}");
    assert!(
        format!("{resp:?}").contains("Invalid JSON in discovered project file"),
        "{resp:?}"
    );
    let _ = fs::remove_dir_all(&dir);
    Ok(())
}

#[test]
fn outside_a_git_repository_discovery_falls_back_to_the_built_in_ignored_dirs()
-> Result<(), Box<dyn Error>> {
    let dir = temp_dir("no-git")?;
    write(&dir, "dads.testing.json", MANIFEST)?;
    write(&dir, "libs/alpha/project.json", VALID_ALPHA)?;
    write(&dir, "node_modules/vendor/package.json", "{ broken")?;
    write(&dir, "libs/alpha/dist/project.json", "{ broken")?;

    let resp = execute_request(request(&dir, Operation::ExpandManifest));
    assert!(resp.ok, "{resp:?}");
    let expanded = resp
        .result
        .and_then(|result| result.manifest)
        .ok_or("missing expanded manifest")?;
    assert_eq!(expanded["projects"].as_array().map(Vec::len), Some(1));

    let _ = fs::remove_dir_all(&dir);
    Ok(())
}
