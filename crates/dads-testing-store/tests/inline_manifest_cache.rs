//! `--cache` in zero-config mode: with no manifest file on disk, receipt keys bind to the
//! canonical bytes of the inline manifest, so a repeat run is served from cache and any change to
//! the inferred manifest invalidates it.

mod support;

use dads_testing_core::NativeRequest;
use dads_testing_core::graph::DependencyGraph;
use serde_json::{Value, json};
use std::error::Error;
use std::fs;
use std::path::Path;
use support::{RecordingStore, TempDir, commit_all, git, mod_node, run_cached, write_file};

fn inline_manifest(counter: &Path, extra_arg: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "workspace": { "root": ".", "fullFallback": { "taskIds": ["api:test"] } },
        "projects": [{ "id": "api", "root": "packages/api", "fallbackDependencies": [] }],
        "tasks": [{
            "id": "api:test",
            "project": "api",
            "kind": "test",
            "execution": {
                "executable": "sh",
                "args": ["-c", format!("printf x >> '{}'", counter.display()), extra_arg]
            },
            "dependsOn": [],
            "impact": { "mode": "project", "paths": [] }
        }]
    })
}

/// A full-scope run is cacheable only with graph evidence, as the language frontend supplies.
fn graph() -> Option<DependencyGraph> {
    Some(DependencyGraph::new(
        vec![mod_node("packages/api/src/index.ts", &["value"], &[])],
        Vec::new(),
    ))
}

fn inline_run(manifest: Value) -> NativeRequest {
    NativeRequest {
        all: true,
        manifest: Some(manifest),
        ..NativeRequest::default()
    }
}

#[test]
fn zero_config_cache_hits_on_repeat_and_misses_when_the_inferred_manifest_changes()
-> Result<(), Box<dyn Error>> {
    let repo = TempDir::new("inline-cache")?;
    let cache = TempDir::new("inline-cache-store")?;
    let counter = cache.0.join("runs.log");
    write_file(
        &repo.0,
        "packages/api/src/index.ts",
        "export const value = 1;\n",
    )?;
    git(&repo.0, &["init", "-q"])?;
    commit_all(&repo.0)?;
    let store = RecordingStore::new(&cache.0);

    let (_, first) = run_cached(
        &repo.0,
        inline_run(inline_manifest(&counter, "a")),
        graph(),
        &store,
    )?;
    assert_eq!(first.counts.cached, 0);
    assert_eq!(first.counts.executed, 1);
    let first_key = store
        .key_for("api:test")
        .ok_or("zero-config run must hash a key")?;
    assert_eq!(fs::read_to_string(&counter)?.len(), 1);

    let (_, second) = run_cached(
        &repo.0,
        inline_run(inline_manifest(&counter, "a")),
        graph(),
        &store,
    )?;
    assert_eq!(second.counts.cached, 1);
    assert_eq!(fs::read_to_string(&counter)?.len(), 1);
    assert_eq!(
        store.key_for("api:test").ok_or("missing repeat key")?,
        first_key
    );

    let (_, third) = run_cached(
        &repo.0,
        inline_run(inline_manifest(&counter, "b")),
        graph(),
        &store,
    )?;
    assert_eq!(third.counts.cached, 0);
    assert_eq!(fs::read_to_string(&counter)?.len(), 2);
    assert_ne!(
        store.key_for("api:test").ok_or("missing changed key")?,
        first_key
    );

    assert!(!repo.0.join("dads.testing.json").exists());
    Ok(())
}
