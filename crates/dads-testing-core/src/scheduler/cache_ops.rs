//! Task preparation, parallel receipt key hashing, and parallel L2 lookups using scoped threads.

use super::progress::{PreparedTask, RunProgress, TaskStatus, rebase_file_for_cwd};
use super::read_guard::should_guard_task;
use super::read_guard_allowlist::AllowlistBuilder;
use super::receipt_keys::compute_task_receipt_key;
use super::results::cached_task_result;
use super::stream;
use crate::discover_vitest_tiers::DADS_TEST_EXPLICIT_FILES_ENV;
use crate::execute::{TestingError, message};
use crate::graph::DependencyGraph;
use crate::manifest::{DeclaredTask, TaskExecution, TestingManifest};
use crate::protocol::{PlanResult, TaskCacheInputs};
use crate::receipts::{ManifestIdentity, TaskReceiptEntry, TaskReceiptStore};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Arc, Mutex, mpsc};
use std::thread;

const MAX_CACHE_WORKERS: usize = 16;
const UPLOAD_WORKERS: usize = 8;

/// Spawns a bounded pool of scoped threads that asynchronously persist passing task receipts.
pub(super) fn spawn_upload_pool<'scope, 'env>(
    scope: &'scope thread::Scope<'scope, 'env>,
    receipts: Option<&'env dyn TaskReceiptStore>,
) -> Option<mpsc::Sender<(String, TaskReceiptEntry)>> {
    let store = receipts?;
    let (tx, rx) = mpsc::channel::<(String, TaskReceiptEntry)>();
    let shared_rx = Arc::new(Mutex::new(rx));
    for _ in 0..UPLOAD_WORKERS {
        let rx_clone = Arc::clone(&shared_rx);
        scope.spawn(move || {
            loop {
                let next = rx_clone.lock().ok().and_then(|guard| guard.recv().ok());
                let Some((key, entry)) = next else {
                    break;
                };
                store.record_pass(&key, &entry);
            }
        });
    }
    Some(tx)
}

struct KeyInput<'a> {
    task: &'a DeclaredTask,
    execution: &'a TaskExecution,
    selected_files: &'a [String],
    cache_inputs: Option<&'a TaskCacheInputs>,
    should_hash: bool,
}

/// Resolves planned decisions against the manifest in plan order and computes receipt keys in
/// parallel when caching is enabled.
pub(super) fn prepare_tasks(
    manifest: &TestingManifest,
    workspace_root: &Path,
    manifest_identity: ManifestIdentity<'_>,
    plan: &PlanResult,
    receipts: Option<&dyn TaskReceiptStore>,
    graph: Option<&DependencyGraph>,
    read_guard_active: bool,
) -> Result<Vec<PreparedTask>, TestingError> {
    let declared: BTreeMap<&str, &DeclaredTask> = manifest
        .tasks
        .iter()
        .map(|task| (task.id.as_str(), task))
        .collect();
    let planned_ids: BTreeSet<&str> = plan.tasks.iter().map(|d| d.id.as_str()).collect();
    let needs_fallback_builder = read_guard_active
        && plan.tasks.iter().any(|decision| {
            decision.decision == "run"
                && decision.read_guard_allowlist.is_none()
                && declared
                    .get(decision.id.as_str())
                    .is_some_and(|task| should_guard_task(&task.kind, &task.execution))
        });
    let allowlist_builder = needs_fallback_builder.then(|| AllowlistBuilder::new(manifest, graph));
    let mut staged = Vec::with_capacity(plan.tasks.len());
    for decision in &plan.tasks {
        let task = declared
            .get(decision.id.as_str())
            .ok_or_else(|| message(format!("Unknown task {}.", decision.id)))?;
        let mut execution = task.execution.clone();
        let base_args_len = execution.args.len();
        if !decision.selected_files.is_empty() {
            execution
                .env
                .insert(DADS_TEST_EXPLICIT_FILES_ENV.to_owned(), "1".to_owned());
            for file in &decision.selected_files {
                execution
                    .args
                    .push(rebase_file_for_cwd(file, execution.cwd.as_deref()));
            }
        }
        let dependencies = task
            .depends_on
            .iter()
            .filter(|dep| planned_ids.contains(dep.as_str()))
            .cloned()
            .collect();
        let allowlist = if read_guard_active
            && decision.decision == "run"
            && should_guard_task(&task.kind, &execution)
        {
            decision.read_guard_allowlist.clone().or_else(|| {
                allowlist_builder
                    .as_ref()
                    .map(|b| b.for_task(task, decision))
            })
        } else {
            None
        };
        staged.push((
            *task,
            execution,
            base_args_len,
            dependencies,
            decision.decision == "run" && task.cache,
            decision.selected_files.as_slice(),
            decision.cache_inputs.as_ref(),
            allowlist,
        ));
    }
    let key_inputs: Vec<KeyInput<'_>> = staged
        .iter()
        .map(
            |(task, execution, _, _, should_hash, selected_files, cache_inputs, _)| KeyInput {
                task,
                execution,
                selected_files,
                cache_inputs: *cache_inputs,
                should_hash: *should_hash,
            },
        )
        .collect();
    let keys = compute_keys_parallel(receipts, &key_inputs, manifest_identity, workspace_root);
    Ok(staged
        .into_iter()
        .zip(keys)
        .map(
            |(
                (task, execution, base_args_len, dependencies, _, selected, _, allowlist),
                receipt_key,
            )| PreparedTask {
                id: task.id.clone(),
                dependencies,
                execution,
                receipt_key,
                cache: task.cache,
                selected_files: selected.to_vec(),
                base_args_len,
                allowlist,
            },
        )
        .collect())
}

fn compute_keys_parallel(
    receipts: Option<&dyn TaskReceiptStore>,
    inputs: &[KeyInput<'_>],
    manifest_identity: ManifestIdentity<'_>,
    workspace_root: &Path,
) -> Vec<Option<String>> {
    let Some(store) = receipts else {
        return vec![None; inputs.len()];
    };
    let hashable_count = inputs.iter().filter(|item| item.should_hash).count();
    if hashable_count <= 1 {
        return inputs
            .iter()
            .map(|item| {
                if item.should_hash {
                    compute_task_receipt_key(
                        Some(store),
                        item.task,
                        item.execution,
                        item.selected_files,
                        item.cache_inputs,
                        manifest_identity,
                        workspace_root,
                    )
                } else {
                    None
                }
            })
            .collect();
    }
    let worker_count = hashable_count.clamp(1, MAX_CACHE_WORKERS);
    let chunk_size = inputs.len().div_ceil(worker_count);
    let mut keys = vec![None; inputs.len()];
    thread::scope(|scope| {
        let mut handles = Vec::new();
        for (chunk_idx, chunk) in inputs.chunks(chunk_size).enumerate() {
            let offset = chunk_idx * chunk_size;
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for item in chunk {
                    let key = if item.should_hash {
                        compute_task_receipt_key(
                            Some(store),
                            item.task,
                            item.execution,
                            item.selected_files,
                            item.cache_inputs,
                            manifest_identity,
                            workspace_root,
                        )
                    } else {
                        None
                    };
                    local.push(key);
                }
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

/// Looks up receipts for all `ready` tasks concurrently (up to 16 scoped threads), preserving the
/// exact input order of `ready`.
pub(super) fn lookup_receipts_parallel(
    store: &dyn TaskReceiptStore,
    prepared: &[PreparedTask],
    ready: &[usize],
) -> Vec<(usize, Option<TaskReceiptEntry>)> {
    if ready.len() <= 1 {
        return ready
            .iter()
            .map(|&index| {
                let entry = prepared[index]
                    .receipt_key
                    .as_deref()
                    .and_then(|key| store.lookup(key));
                (index, entry)
            })
            .collect();
    }
    let worker_count = ready.len().clamp(1, MAX_CACHE_WORKERS);
    let chunk_size = ready.len().div_ceil(worker_count);
    let mut results: Vec<Option<(usize, Option<TaskReceiptEntry>)>> =
        (0..ready.len()).map(|_| None).collect();
    thread::scope(|scope| {
        let mut handles = Vec::new();
        for (chunk_idx, chunk) in ready.chunks(chunk_size).enumerate() {
            let offset = chunk_idx * chunk_size;
            handles.push(scope.spawn(move || {
                let mut local = Vec::with_capacity(chunk.len());
                for &index in chunk {
                    let entry = prepared[index]
                        .receipt_key
                        .as_deref()
                        .and_then(|key| store.lookup(key));
                    local.push((index, entry));
                }
                (offset, local)
            }));
        }
        for handle in handles {
            if let Ok((offset, local)) = handle.join() {
                for (i, item) in local.into_iter().enumerate() {
                    if let Some(slot) = results.get_mut(offset + i) {
                        *slot = Some(item);
                    }
                }
            }
        }
    });
    results.into_iter().flatten().collect()
}

/// Checks each newly ready task against the receipt store at most once per run, applying cached
/// hits immediately while preserving exact `ready` order for tasks that must execute.
pub(super) fn serve_cached_receipts(
    prepared: &[PreparedTask],
    ready: &[usize],
    receipts: Option<&dyn TaskReceiptStore>,
    checked_cache: &mut [bool],
    progress: &mut RunProgress,
    stream_enabled: bool,
) -> (Vec<usize>, bool) {
    let Some(store) = receipts else {
        return (ready.to_vec(), false);
    };
    let unchecked: Vec<usize> = ready
        .iter()
        .copied()
        .filter(|&index| !checked_cache.get(index).copied().unwrap_or(false))
        .collect();
    let mut hits = BTreeMap::new();
    if !unchecked.is_empty() {
        for (index, maybe_entry) in lookup_receipts_parallel(store, prepared, &unchecked) {
            if let Some(slot) = checked_cache.get_mut(index) {
                *slot = true;
            }
            if let Some(entry) = maybe_entry {
                hits.insert(index, entry);
            }
        }
    }
    let mut to_spawn = Vec::with_capacity(ready.len());
    let mut hit_cache = false;
    for &index in ready {
        if let Some(entry) = hits.remove(&index) {
            let task = &prepared[index];
            progress.results[index] =
                Some(cached_task_result(&task.id, entry.stdout, entry.stderr));
            progress
                .statuses
                .insert(task.id.clone(), TaskStatus::Executed);
            progress.counts.executed += 1;
            progress.counts.cached += 1;
            stream::emit_cached(stream_enabled, &task.id);
            hit_cache = true;
            continue;
        }
        to_spawn.push(index);
    }
    (to_spawn, hit_cache)
}
