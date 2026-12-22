//! Content-hashed task receipt boundary.
//!
//! Receipts are strictly opt-in (`--cache`). The core defines the trait and input description so
//! it stays free of hashing and filesystem persistence crates; `dads-testing-store` provides the
//! SHA-256 atomic file store under Git metadata.

use crate::manifest_slice::TaskManifestSlice;
use crate::protocol::{ExplainedReceiptKey, TaskModuleClosure, TaskOutput};
use std::collections::BTreeMap;
use std::path::Path;

/// The manifest bytes a receipt key binds to: the declared file on disk, or the canonical
/// serialized manifest a host sent inline in zero-config mode (no file exists to read).
#[derive(Debug, Clone, Copy)]
pub enum ManifestIdentity<'a> {
    File(&'a Path),
    Inline(&'a [u8]),
}

pub struct TaskReceiptRequest<'a> {
    pub task_id: &'a str,
    pub project: &'a str,
    pub executable: &'a str,
    pub args: &'a [String],
    pub cwd: Option<&'a str>,
    pub shell: bool,
    pub env: &'a BTreeMap<String, String>,
    pub setup_files: &'a [String],
    pub selected_files: &'a [String],
    pub project_roots: &'a [String],
    pub impact_paths: &'a [String],
    pub extra_files: &'a [String],
    /// Files under `project_roots` that the module graph proves this invocation does not load. A
    /// store must hash them anyway when a command or configuration file names one of them.
    pub excluded_files: &'a [String],
    pub manifest: ManifestIdentity<'a>,
    /// The part of the manifest that can affect this task. `None` binds the key to every byte of
    /// `manifest`, and to whole tsconfig and lockfile bytes.
    pub manifest_slice: Option<&'a TaskManifestSlice>,
    /// What the proven module closure imports. `None` binds the key to whole tsconfig and
    /// lockfile bytes.
    pub module_closure: Option<&'a TaskModuleClosure>,
    pub workspace_root: &'a Path,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskReceiptEntry {
    pub stdout: Option<TaskOutput>,
    pub stderr: Option<TaskOutput>,
}

pub trait TaskReceiptStore: Sync {
    /// Resets per-run ephemeral memoization caches (workspace file inventory, per-file hashes,
    /// remote bucket listings) before starting a new scheduled run.
    fn begin_run(&self) {}
    /// Computes the exact content-addressed key for this task invocation, or `None` when inputs
    /// cannot be hashed safely (fail-closed: caller executes without caching).
    fn compute_key(&self, request: &TaskReceiptRequest<'_>) -> Option<String>;
    /// Computes the same key as `compute_key` together with the breakdown it was hashed from. A
    /// store that cannot explain its keys answers `None`.
    fn explain_key(&self, _request: &TaskReceiptRequest<'_>) -> Option<ExplainedReceiptKey> {
        None
    }
    /// Looks up a previously verified passing receipt for `key`.
    fn lookup(&self, key: &str) -> Option<TaskReceiptEntry>;
    /// Atomically persists a verified passing receipt for `key`.
    fn record_pass(&self, key: &str, entry: &TaskReceiptEntry);
}
