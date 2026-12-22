//! Crash-safe content-hashed task receipt store persisted under Git metadata.
//!
//! Implements the exact invalidation rules verified in `specs/dad-test/snapshot_store.qnt`:
//! - Keys hash the named components of a `ReceiptKeyBreakdown`: receipt version, task id, project
//!   id, exact command/args/cwd/shell, selected files, the task's manifest slice, the tsconfig
//!   options and lockfile packages its module closure can reach, workspace policy files, declared
//!   `impact_paths`, `extra_files`, and every regular file inside the planner-computed project
//!   roots and matched impact paths.
//! - Any symlink inside an input tree, unreadable file, or corrupt receipt fails closed (cache
//!   miss / no caching).
//! - Only passing executions (`exit_code == 0`) are persisted, via atomic temp-file + rename.

use crate::cache_dir::write_file_atomically;
use crate::git_state::git_dir;
use crate::receipt_breakdown::build_breakdown;
use crate::receipt_cache::RunMemoCache;
use crate::receipt_digest::receipt_key;
use crate::remote_receipts::RemoteReceiptClient;
use dads_testing_core::{
    ExplainedReceiptKey, TaskOutput, TaskReceiptEntry, TaskReceiptRequest, TaskReceiptStore,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const RECEIPT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredReceipt {
    schema_version: u32,
    key: String,
    passed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stdout: Option<TaskOutput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stderr: Option<TaskOutput>,
}

pub struct FileReceiptStore {
    receipts_dir: PathBuf,
    remote: Option<RemoteReceiptClient>,
    memo: RunMemoCache,
}

impl FileReceiptStore {
    /// Resolves `<git-dir>/dads-testing/receipts/v1` for `workspace_root`, returning `None` if
    /// `workspace_root` is not inside a Git repository.
    pub fn for_workspace(workspace_root: &Path) -> Option<Self> {
        let canonical = fs::canonicalize(workspace_root).ok()?;
        let git_metadata = git_dir(&canonical)?;
        Some(Self {
            receipts_dir: git_metadata
                .join("dads-testing")
                .join("receipts")
                .join(format!("v{RECEIPT_SCHEMA_VERSION}")),
            remote: None,
            memo: RunMemoCache::default(),
        })
    }

    /// Resolves `<cache_dir>/receipts/v1` for an explicit local disk cache directory shared across
    /// worktrees or local agents.
    pub fn for_cache_dir(cache_dir: &Path) -> Self {
        Self {
            receipts_dir: cache_dir
                .join("receipts")
                .join(format!("v{RECEIPT_SCHEMA_VERSION}")),
            remote: None,
            memo: RunMemoCache::default(),
        }
    }

    /// Attaches an optional L2 remote receipt store (`file://`, `http://`, or `https://`).
    /// Unrecognized URL schemes are ignored fail-closed (L1-only).
    #[must_use]
    pub fn with_remote_url(mut self, url: &str, token: Option<String>) -> Self {
        self.remote = RemoteReceiptClient::from_url(url, token);
        self
    }

    #[cfg(test)]
    pub(crate) fn receipts_dir(&self) -> &Path {
        &self.receipts_dir
    }

    #[cfg(test)]
    pub(crate) fn in_directory(receipts_dir: PathBuf) -> Self {
        Self {
            receipts_dir,
            remote: None,
            memo: RunMemoCache::default(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with_remote_client(mut self, remote: RemoteReceiptClient) -> Self {
        self.remote = Some(remote);
        self
    }

    fn receipt_path(&self, key: &str) -> Option<PathBuf> {
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        Some(self.receipts_dir.join(format!("{key}.json")))
    }

    fn write_l1(&self, key: &str, bytes: &[u8]) {
        let Some(final_path) = self.receipt_path(key) else {
            return;
        };
        write_file_atomically(&self.receipts_dir, key, &final_path, bytes);
    }
}

impl TaskReceiptStore for FileReceiptStore {
    fn begin_run(&self) {
        self.memo.clear();
        if let Some(remote) = &self.remote {
            remote.begin_run();
        }
    }

    fn compute_key(&self, request: &TaskReceiptRequest<'_>) -> Option<String> {
        build_breakdown(request, &self.memo).map(|breakdown| receipt_key(&breakdown))
    }

    fn explain_key(&self, request: &TaskReceiptRequest<'_>) -> Option<ExplainedReceiptKey> {
        let breakdown = build_breakdown(request, &self.memo)?;
        Some(ExplainedReceiptKey {
            key: receipt_key(&breakdown),
            breakdown,
        })
    }

    fn lookup(&self, key: &str) -> Option<TaskReceiptEntry> {
        let path = self.receipt_path(key)?;
        if let Ok(raw) = fs::read(&path)
            && let Some(entry) = parse_verified_receipt(&raw, key)
        {
            return Some(entry);
        }
        let remote = self.remote.as_ref()?;
        let remote_bytes = remote.get(key)?;
        let entry = parse_verified_receipt(&remote_bytes, key)?;
        self.write_l1(key, &remote_bytes);
        Some(entry)
    }

    fn record_pass(&self, key: &str, entry: &TaskReceiptEntry) {
        if self.receipt_path(key).is_none() {
            return;
        }
        let payload = StoredReceipt {
            schema_version: RECEIPT_SCHEMA_VERSION,
            key: key.to_owned(),
            passed: true,
            stdout: entry.stdout.clone(),
            stderr: entry.stderr.clone(),
        };
        let Ok(bytes) = serde_json::to_vec(&payload) else {
            return;
        };
        self.write_l1(key, &bytes);
        if let Some(remote) = &self.remote {
            remote.put(key, &bytes);
        }
    }
}

fn parse_verified_receipt(raw: &[u8], expected_key: &str) -> Option<TaskReceiptEntry> {
    let stored: StoredReceipt = serde_json::from_slice(raw).ok()?;
    if stored.schema_version != RECEIPT_SCHEMA_VERSION
        || stored.key != expected_key
        || !stored.passed
    {
        return None;
    }
    Some(TaskReceiptEntry {
        stdout: stored.stdout,
        stderr: stored.stderr,
    })
}
