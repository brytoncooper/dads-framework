//! Zero-config mode: a host-synthesized manifest sent inline on the request replaces
//! `dads.testing.json` for every operation, never touches the disk, and never masks an explicitly
//! named manifest file that is missing.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use dads_testing_core::{
    NativeRequest, NativeResponse, Operation, PROTOCOL_SCHEMA_VERSION, execute_request,
    inline_manifest_bytes,
};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "dads-inline-manifest-{label}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("packages/api/src")).unwrap();
        fs::write(
            dir.join("packages/api/src/index.ts"),
            "export const value = 1;\n",
        )
        .unwrap();
        Self(dir)
    }

    fn root(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn inferred_manifest() -> Value {
    json!({
        "schemaVersion": 1,
        "workspace": { "root": ".", "fullFallback": { "taskIds": ["api:test"] } },
        "projects": [{ "id": "api", "root": "packages/api", "fallbackDependencies": [] }],
        "tasks": [{
            "id": "api:test",
            "project": "api",
            "kind": "test",
            "execution": { "executable": "true", "args": [] },
            "dependsOn": [],
            "impact": { "mode": "project", "paths": [] }
        }]
    })
}

fn inline_request(workspace: &TempDir, operation: Operation) -> NativeRequest {
    NativeRequest {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        operation,
        workspace_root: workspace.root(),
        manifest: Some(inferred_manifest()),
        all: true,
        ..NativeRequest::default()
    }
}

fn assert_no_manifest_written(workspace: &TempDir) {
    assert!(
        !workspace.0.join("dads.testing.json").exists(),
        "zero-config mode must not write dads.testing.json"
    );
}

fn error_of(response: &NativeResponse) -> &str {
    assert!(!response.ok, "expected a refusal: {response:?}");
    response.error.as_deref().unwrap_or_default()
}

#[test]
fn inline_manifest_plans_without_a_manifest_file() {
    let workspace = TempDir::new("plan");
    let response = execute_request(inline_request(&workspace, Operation::Plan));
    assert!(response.ok, "{response:?}");
    let plan = response.result.unwrap().plan;
    assert_eq!(plan.counts.run, 1);
    assert_eq!(plan.tasks[0].id, "api:test");
    assert_no_manifest_written(&workspace);
}

#[test]
fn inline_manifest_runs_without_a_manifest_file() {
    let workspace = TempDir::new("run");
    let response = execute_request(inline_request(&workspace, Operation::Run));
    assert!(response.ok, "{response:?}");
    let run = response.result.unwrap().run.unwrap();
    assert_eq!(run.exit_code, 0);
    assert_eq!(run.counts.executed, 1);
    assert_no_manifest_written(&workspace);
}

#[test]
fn inline_manifest_serves_hotspots_doctor_and_expand_manifest() {
    let workspace = TempDir::new("graph-ops");
    for operation in [
        Operation::Hotspots,
        Operation::Doctor,
        Operation::Diagnose,
        Operation::ExpandManifest,
    ] {
        let response = execute_request(NativeRequest {
            all: false,
            ..inline_request(&workspace, operation)
        });
        assert!(response.ok, "{response:?}");
    }
    assert_no_manifest_written(&workspace);
}

#[test]
fn inline_manifest_and_manifest_path_together_are_refused() {
    let workspace = TempDir::new("both");
    let response = execute_request(NativeRequest {
        manifest_path: Some("dads.testing.json".into()),
        ..inline_request(&workspace, Operation::Plan)
    });
    assert!(error_of(&response).contains("manifest and manifestPath cannot both be set"));
}

#[test]
fn explicit_missing_manifest_path_fails_closed() {
    let workspace = TempDir::new("explicit-missing");
    let response = execute_request(NativeRequest {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        operation: Operation::Plan,
        workspace_root: workspace.root(),
        manifest_path: Some("custom.testing.json".into()),
        all: true,
        ..NativeRequest::default()
    });
    assert!(error_of(&response).contains("Manifest not found: custom.testing.json"));
}

#[test]
fn missing_default_manifest_without_inline_manifest_fails_closed() {
    let workspace = TempDir::new("default-missing");
    let response = execute_request(NativeRequest {
        manifest: None,
        ..inline_request(&workspace, Operation::Plan)
    });
    assert!(error_of(&response).contains("manifestPath"));
}

#[test]
fn invalid_inline_manifest_is_labeled_inferred() {
    let workspace = TempDir::new("invalid");
    let response = execute_request(NativeRequest {
        manifest: Some(json!({ "schemaVersion": 1, "projects": "nope" })),
        ..inline_request(&workspace, Operation::Plan)
    });
    assert!(error_of(&response).contains("<inferred>"));
}

#[test]
fn inline_manifest_that_fails_validation_is_refused() {
    let workspace = TempDir::new("unknown-dependency");
    let mut manifest = inferred_manifest();
    manifest["tasks"][0]["dependsOn"] = json!(["missing:task"]);
    let response = execute_request(NativeRequest {
        manifest: Some(manifest),
        ..inline_request(&workspace, Operation::Plan)
    });
    assert!(!response.ok, "{response:?}");
}

#[test]
fn inline_manifest_bytes_are_canonical_and_content_addressed() {
    let workspace = TempDir::new("bytes");
    let request = inline_request(&workspace, Operation::Run);
    let first = inline_manifest_bytes(&request).unwrap();
    let again = inline_manifest_bytes(&inline_request(&workspace, Operation::Run)).unwrap();
    assert_eq!(first, again);

    let mut changed = inferred_manifest();
    changed["tasks"][0]["execution"]["args"] = json!(["--changed"]);
    let changed_bytes = inline_manifest_bytes(&NativeRequest {
        manifest: Some(changed),
        ..inline_request(&workspace, Operation::Run)
    })
    .unwrap();
    assert_ne!(first, changed_bytes);

    let without_inline = NativeRequest {
        manifest: None,
        ..inline_request(&workspace, Operation::Run)
    };
    assert!(inline_manifest_bytes(&without_inline).is_none());
}
