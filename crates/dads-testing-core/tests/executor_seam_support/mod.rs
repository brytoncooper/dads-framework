//! Shared fixtures for the `TaskExecutor` seam tests: a throwaway workspace, an in-memory receipt
//! store, and the canned result a mock executor reports.

use dads_testing_core::{
    RunResult, TaskOutput, TaskReceiptEntry, TaskReceiptRequest, TaskReceiptStore, TaskRunResult,
};
use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub type TestResult = Result<(), Box<dyn Error>>;

pub struct Workspace(pub PathBuf);

impl Workspace {
    pub fn create(name: &str) -> Result<Self, Box<dyn Error>> {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let path = std::env::temp_dir().join(format!(
            "dads-executor-seam-{name}-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Keys every task by id so tests can predict exactly which receipts were recorded.
#[derive(Default)]
pub struct MemoryReceiptStore {
    entries: Mutex<BTreeMap<String, TaskReceiptEntry>>,
}

impl MemoryReceiptStore {
    pub fn keys(&self) -> BTreeSet<String> {
        self.entries
            .lock()
            .map(|e| e.keys().cloned().collect())
            .unwrap_or_default()
    }
}

impl TaskReceiptStore for MemoryReceiptStore {
    fn compute_key(&self, request: &TaskReceiptRequest<'_>) -> Option<String> {
        Some(format!("key-{}", request.task_id))
    }

    fn lookup(&self, key: &str) -> Option<TaskReceiptEntry> {
        self.entries.lock().ok()?.get(key).cloned()
    }

    fn record_pass(&self, key: &str, entry: &TaskReceiptEntry) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.insert(key.to_owned(), entry.clone());
        }
    }
}

/// A finished task as a mock executor reports it: exit 0 when `passed`, otherwise exit 7.
pub fn mock_result(id: &str, passed: bool, text: String) -> TaskRunResult {
    TaskRunResult {
        id: id.to_owned(),
        status: if passed { "executed" } else { "failed" }.into(),
        exit_code: Some(if passed { 0 } else { 7 }),
        duration_ms: Some(1),
        stdout: Some(TaskOutput {
            text,
            truncated: false,
        }),
        stderr: None,
        error: None,
        cached: false,
        undeclared_reads: Vec::new(),
    }
}

pub fn find<'a>(run: &'a RunResult, id: &str) -> Result<&'a TaskRunResult, Box<dyn Error>> {
    Ok(run
        .tasks
        .iter()
        .find(|task| task.id == id)
        .ok_or(format!("missing {id}"))?)
}

pub fn ids(values: &[&str]) -> BTreeSet<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}
