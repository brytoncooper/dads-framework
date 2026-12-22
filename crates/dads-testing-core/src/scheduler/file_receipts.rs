//! Receipts of single test files. When a narrowed task has no receipt for its whole selection,
//! each selected file is looked up on its own, and only the files without one are run.

use super::batch::WorkUnit;
use super::cache_ops::lookup_keys_parallel;
use super::progress::PreparedTask;
use super::receipt_keys::{KeyInput, ReceiptKeyContext, compute_keys_parallel, planned_execution};
use super::vitest_batch::VitestBatchMember;
use crate::discover_vitest::{find_vitest_config, runs_vitest};
use crate::manifest::{DeclaredTask, TaskExecution, TestingManifest};
use crate::protocol::{PlanResult, TaskFileCacheInputs, TaskOutput, TaskRunResult};
use crate::receipts::{TaskReceiptEntry, TaskReceiptStore};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::mpsc;

pub(super) struct FileReceipts<'a> {
    pub(super) manifest: &'a TestingManifest,
    pub(super) plan: &'a PlanResult,
    pub(super) workspace_root: &'a Path,
    pub(super) store: &'a dyn TaskReceiptStore,
    pub(super) context: &'a ReceiptKeyContext<'a>,
}

impl<'a> FileReceipts<'a> {
    fn inputs_of(&self, index: usize) -> Option<&'a TaskFileCacheInputs> {
        self.plan.tasks.get(index)?.file_cache_inputs.as_ref()
    }

    /// How many test files a receipt for the whole selection stands for, when they are counted.
    pub(super) fn files_behind_whole_receipt(&self, index: usize, task: &PreparedTask) -> usize {
        self.inputs_of(index)
            .map_or(0, |_| task.selected_files.len())
    }

    /// Takes every file with a receipt out of what `prepared` runs, and records the keys of the
    /// rest. An empty selection afterwards means every file was served.
    pub(super) fn serve_files(&self, index: usize, prepared: &mut PreparedTask) {
        let Some(inputs) = self.inputs_of(index) else {
            return;
        };
        let Some(task) = self
            .manifest
            .tasks
            .iter()
            .find(|task| task.id == prepared.id)
        else {
            return;
        };
        let mut keys = self.keys_of(task, inputs, &prepared.selected_files);
        let served: Vec<bool> = {
            let lookups: Vec<Option<&str>> = prepared
                .selected_files
                .iter()
                .map(|file| keys.get(file).map(String::as_str))
                .collect();
            lookup_keys_parallel(self.store, &lookups)
                .iter()
                .map(Option::is_some)
                .collect()
        };
        let remaining: Vec<String> = prepared
            .selected_files
            .iter()
            .zip(&served)
            .filter(|(_, served)| !**served)
            .map(|(file, _)| file.clone())
            .collect();
        prepared.cached_files = prepared.selected_files.len() - remaining.len();
        if prepared.cached_files > 0 {
            prepared.execution = planned_execution(task, &remaining);
            keys.retain(|file, _| remaining.contains(file));
            prepared.selected_files = remaining;
        }
        prepared.attributes_files =
            prepared.selected_files.len() > 1 && !keys.is_empty() && self.can_attribute_files(task);
        prepared.file_keys = keys;
    }

    fn keys_of(
        &self,
        task: &DeclaredTask,
        inputs: &TaskFileCacheInputs,
        selected_files: &[String],
    ) -> BTreeMap<String, String> {
        struct FileKeySource {
            execution: TaskExecution,
            excluded_files: Vec<String>,
        }
        let files: Vec<_> = inputs
            .files
            .iter()
            .filter(|entry| entry.cache_inputs.cacheable && selected_files.contains(&entry.file))
            .collect();
        let sources: Vec<FileKeySource> = files
            .iter()
            .map(|entry| {
                let loaded: HashSet<&String> = entry.loaded_modules.iter().collect();
                FileKeySource {
                    execution: planned_execution(task, std::slice::from_ref(&entry.file)),
                    excluded_files: inputs
                        .separable_modules
                        .iter()
                        .filter(|module| !loaded.contains(module))
                        .cloned()
                        .collect(),
                }
            })
            .collect();
        let key_inputs: Vec<KeyInput<'_>> = files
            .iter()
            .zip(&sources)
            .map(|(entry, source)| KeyInput {
                task,
                execution: &source.execution,
                selected_files: std::slice::from_ref(&entry.file),
                cache_inputs: Some(&entry.cache_inputs),
                excluded_files: &source.excluded_files,
                should_hash: true,
            })
            .collect();
        compute_keys_parallel(Some(self.store), &key_inputs, self.context)
            .into_iter()
            .zip(&files)
            .filter_map(|(key, entry)| Some((entry.file.clone(), key?)))
            .collect()
    }

    /// Whether one run of several files can say which of them passed. Attribution replaces the
    /// reporters a run writes, so a task that sets up its own keeps them and forgoes it.
    fn can_attribute_files(&self, task: &DeclaredTask) -> bool {
        let writes_own_report = task
            .execution
            .args
            .iter()
            .any(|arg| arg.starts_with("--outputFile") || arg.starts_with("--reporter"));
        if !runs_vitest(&task.execution) || writes_own_report {
            return false;
        }
        let project_root = self
            .manifest
            .projects
            .iter()
            .find(|project| project.id == task.project)
            .map_or(".", |project| project.root.as_str());
        find_vitest_config(self.workspace_root, project_root)
            .or_else(|| find_vitest_config(self.workspace_root, "."))
            .is_none_or(|config| {
                fs::read_to_string(self.workspace_root.join(config)).is_ok_and(|source| {
                    !source.contains("reporters") && !source.contains("outputFile")
                })
            })
    }
}

/// The members `index` contributes to an attributed run: one per file when each file's outcome is
/// recorded on its own, otherwise one for the task.
pub(super) fn attributed_members(task: &PreparedTask, index: usize) -> Vec<VitestBatchMember> {
    if !task.attributes_files {
        return vec![VitestBatchMember {
            index,
            id: task.id.clone(),
            receipt_key: task.receipt_key.clone(),
            selected_files: task.selected_files.clone(),
        }];
    }
    task.selected_files
        .iter()
        .map(|file| VitestBatchMember {
            index,
            id: format!("{}#{file}", task.id),
            receipt_key: task.file_keys.get(file).cloned(),
            selected_files: vec![file.clone()],
        })
        .collect()
}

/// One task's files as an attributed run of their own.
pub(super) fn attributed_unit(task: &PreparedTask, index: usize) -> WorkUnit {
    let mut execution = task.execution.clone();
    execution.args.truncate(task.base_args_len);
    execution.file_narrowing = None;
    execution.batch = None;
    WorkUnit::VitestBatch {
        indices: vec![index],
        execution: Box::new(execution),
        members: attributed_members(task, index),
    }
}

/// Joins the outcomes of one task's files back into the task's outcome. `None` when any of them
/// could not be established, in which case the task has to run again as a whole.
pub(super) fn merge_file_results(
    task: &PreparedTask,
    results: Vec<TaskRunResult>,
) -> Option<TaskRunResult> {
    if results.iter().any(|result| result.error.is_some()) {
        return None;
    }
    let mut merged = TaskRunResult {
        id: task.id.clone(),
        status: "executed".into(),
        exit_code: Some(0),
        duration_ms: Some(0),
        stdout: None,
        stderr: None,
        error: None,
        cached: false,
        undeclared_reads: Vec::new(),
    };
    let any_failed = results.iter().any(|result| !passed(result));
    let mut failure_output: Vec<TaskOutput> = Vec::new();
    for result in results {
        let duration_ms = result.duration_ms.unwrap_or(0);
        merged.duration_ms = merged
            .duration_ms
            .map(|sum| sum.saturating_add(duration_ms));
        if passed(&result) == any_failed {
            merged.undeclared_reads.extend(result.undeclared_reads);
            continue;
        }
        if any_failed && merged.exit_code == Some(0) {
            merged.status = "failed".into();
            merged.exit_code = result.exit_code.filter(|&code| code != 0).or(Some(1));
        }
        merged.stdout = merged.stdout.or(result.stdout);
        if any_failed {
            failure_output.extend(result.stderr);
        } else {
            merged.stderr = merged.stderr.or(result.stderr);
        }
        merged.undeclared_reads.extend(result.undeclared_reads);
    }
    if !failure_output.is_empty() {
        let mut texts: Vec<&str> = Vec::new();
        for output in &failure_output {
            if !texts.contains(&output.text.as_str()) {
                texts.push(&output.text);
            }
        }
        merged.stderr = Some(TaskOutput {
            text: texts.join("\n"),
            truncated: failure_output.iter().any(|output| output.truncated),
        });
    }
    Some(merged)
}

/// Records every file of an attributed run that passed. A run that read something undeclared
/// proves nothing about any of its files.
pub(super) fn record_passed_files(
    task: &PreparedTask,
    results: &[TaskRunResult],
    sender: Option<&mpsc::Sender<(String, TaskReceiptEntry)>>,
) {
    let Some(sender) = sender else {
        return;
    };
    if results
        .iter()
        .any(|result| result.error.is_some() || !result.undeclared_reads.is_empty())
    {
        return;
    }
    for (file, result) in task.selected_files.iter().zip(results) {
        if passed(result) {
            send_file_receipt(task, file, sender);
        }
    }
}

/// Records the only file a passing run of `task` executed. With more than one, passing as a whole
/// does not show that the runner picked up each of them.
pub(super) fn record_only_file(
    task: &PreparedTask,
    sender: &mpsc::Sender<(String, TaskReceiptEntry)>,
) {
    if let [file] = task.selected_files.as_slice() {
        send_file_receipt(task, file, sender);
    }
}

fn send_file_receipt(
    task: &PreparedTask,
    file: &str,
    sender: &mpsc::Sender<(String, TaskReceiptEntry)>,
) {
    if let Some(key) = task.file_keys.get(file) {
        // The output belongs to the run that printed it, not to one of its files.
        let entry = TaskReceiptEntry {
            stdout: None,
            stderr: None,
        };
        let _ = sender.send((key.clone(), entry));
    }
}

fn passed(result: &TaskRunResult) -> bool {
    result.status == "executed" && result.exit_code == Some(0)
}
