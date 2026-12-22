//! Builds content-hashed receipt keys strictly from the planner-computed `TaskCacheInputs`.
//!
//! Fails closed (`None`) whenever `cache_inputs` is absent or marks the task non-cacheable so the
//! scheduler never invents an independent dependency closure.
use super::progress::rebase_file_for_cwd;
use crate::discover_vitest_tiers::DADS_TEST_EXPLICIT_FILES_ENV;
use crate::manifest::{DeclaredTask, TaskExecution, TestingManifest};
use crate::manifest_slice::ManifestSlicer;
use crate::protocol::{PlanResult, TaskCacheInputs, TaskCacheKey};
use crate::receipts::{ManifestIdentity, TaskReceiptRequest, TaskReceiptStore};
use std::path::Path;
use std::thread;

const MAX_KEY_WORKERS: usize = 16;

/// What every receipt key of one run is computed against.
pub(super) struct ReceiptKeyContext<'a> {
    slicer: ManifestSlicer<'a>,
    manifest_identity: ManifestIdentity<'a>,
    workspace_root: &'a Path,
}

impl<'a> ReceiptKeyContext<'a> {
    pub(super) fn new(
        manifest: &'a TestingManifest,
        manifest_identity: ManifestIdentity<'a>,
        workspace_root: &'a Path,
    ) -> Self {
        Self {
            slicer: ManifestSlicer::new(manifest),
            manifest_identity,
            workspace_root,
        }
    }

    /// Hands `answer` the receipt request for one task, or returns `None` for a task whose inputs
    /// the planner could not bound.
    fn with_request<T>(
        &self,
        input: &KeyInput<'_>,
        answer: impl FnOnce(&TaskReceiptRequest<'_>) -> Option<T>,
    ) -> Option<T> {
        let KeyInput {
            task,
            execution,
            selected_files,
            ..
        } = *input;
        let inputs = input.cache_inputs.filter(|inputs| inputs.cacheable)?;
        let setup_files: &[String] = execution
            .file_narrowing
            .as_ref()
            .map_or(&[], |narrowing| narrowing.setup_files.as_slice());
        let module_closure = inputs.module_closure.as_ref();
        let manifest_slice = self.slicer.for_task(task, module_closure);
        answer(&TaskReceiptRequest {
            task_id: &task.id,
            project: &task.project,
            executable: &execution.executable,
            args: &execution.args,
            cwd: execution.cwd.as_deref(),
            shell: execution.shell,
            env: &execution.env,
            setup_files,
            selected_files,
            project_roots: &inputs.project_roots,
            impact_paths: &inputs.impact_paths,
            extra_files: &inputs.extra_files,
            excluded_files: input.excluded_files,
            manifest: self.manifest_identity,
            manifest_slice: manifest_slice.as_ref(),
            module_closure,
            workspace_root: self.workspace_root,
        })
    }
}

/// One task's contribution to its receipt key.
pub(super) struct KeyInput<'a> {
    pub(super) task: &'a DeclaredTask,
    pub(super) execution: &'a TaskExecution,
    pub(super) selected_files: &'a [String],
    pub(super) cache_inputs: Option<&'a TaskCacheInputs>,
    /// Project files the plan proves this execution does not load.
    pub(super) excluded_files: &'a [String],
    pub(super) should_hash: bool,
}

/// The command a planned task actually runs: its declared execution, plus any narrowed files.
pub(super) fn planned_execution(task: &DeclaredTask, selected_files: &[String]) -> TaskExecution {
    let mut execution = task.execution.clone();
    if !selected_files.is_empty() {
        execution
            .env
            .insert(DADS_TEST_EXPLICIT_FILES_ENV.to_owned(), "1".to_owned());
        for file in selected_files {
            let argument = rebase_file_for_cwd(file, execution.cwd.as_deref());
            execution.args.push(argument);
        }
    }
    execution
}

/// The receipt key breakdown of every runnable task, in plan order, computed exactly as `run`
/// computes the key it looks up.
pub(crate) fn explain_receipt_keys(
    manifest: &TestingManifest,
    workspace_root: &Path,
    manifest_identity: ManifestIdentity<'_>,
    plan: &PlanResult,
    store: &dyn TaskReceiptStore,
) -> Vec<TaskCacheKey> {
    store.begin_run();
    let context = ReceiptKeyContext::new(manifest, manifest_identity, workspace_root);
    plan.tasks
        .iter()
        .filter(|decision| decision.decision == "run")
        .filter_map(|decision| {
            let task = manifest.tasks.iter().find(|task| task.id == decision.id)?;
            let execution = planned_execution(task, &decision.selected_files);
            let input = KeyInput {
                task,
                execution: &execution,
                selected_files: &decision.selected_files,
                cache_inputs: decision.cache_inputs.as_ref(),
                excluded_files: &[],
                should_hash: task.cache,
            };
            let explained = input
                .should_hash
                .then(|| context.with_request(&input, |request| store.explain_key(request)))
                .flatten();
            Some(TaskCacheKey {
                task_id: task.id.clone(),
                cacheable: explained.is_some(),
                explained,
            })
        })
        .collect()
}

/// Computes the key of every input that should be hashed, on up to 16 scoped threads, preserving
/// the order of `inputs`.
pub(super) fn compute_keys_parallel(
    receipts: Option<&dyn TaskReceiptStore>,
    inputs: &[KeyInput<'_>],
    context: &ReceiptKeyContext<'_>,
) -> Vec<Option<String>> {
    let Some(store) = receipts else {
        return vec![None; inputs.len()];
    };
    let key_of = |input: &KeyInput<'_>| {
        input
            .should_hash
            .then(|| context.with_request(input, |request| store.compute_key(request)))
            .flatten()
    };
    let hashable_count = inputs.iter().filter(|item| item.should_hash).count();
    if hashable_count <= 1 {
        return inputs.iter().map(key_of).collect();
    }
    let worker_count = hashable_count.clamp(1, MAX_KEY_WORKERS);
    let chunk_size = inputs.len().div_ceil(worker_count);
    let mut keys = vec![None; inputs.len()];
    thread::scope(|scope| {
        let mut handles = Vec::new();
        for (chunk_idx, chunk) in inputs.chunks(chunk_size).enumerate() {
            let offset = chunk_idx * chunk_size;
            handles.push(scope.spawn(move || {
                let local: Vec<Option<String>> = chunk.iter().map(key_of).collect();
                (offset, local)
            }));
        }
        for handle in handles {
            if let Ok((offset, local)) = handle.join() {
                for (i, key) in local.into_iter().enumerate() {
                    if let Some(slot) = keys.get_mut(offset + i) {
                        *slot = key;
                    }
                }
            }
        }
    });
    keys
}
