//! Task preparation, parallel receipt key hashing, and parallel L2 lookups using scoped threads.

use super::file_receipts::FileReceipts;
use super::progress::{PreparedTask, RunProgress, TaskStatus};
use super::read_guard::should_guard_task;
use super::read_guard_allowlist::AllowlistBuilder;
use super::receipt_keys::{KeyInput, ReceiptKeyContext, compute_keys_parallel, planned_execution};
use super::results::cached_task_result;
use super::stream;
use crate::execute::{TestingError, message};
use crate::graph::DependencyGraph;
use crate::manifest::{DeclaredTask, TestingManifest};
use crate::protocol::PlanResult;
use crate::receipts::{TaskReceiptEntry, TaskReceiptStore};
use std::collections::{BTreeMap, BTreeSet};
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

/// Resolves planned decisions against the manifest in plan order and computes receipt keys in
/// parallel when caching is enabled.
pub(super) fn prepare_tasks(
    manifest: &TestingManifest,
    context: &ReceiptKeyContext<'_>,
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
        let execution = planned_execution(task, &decision.selected_files);
        let base_args_len = task.execution.args.len();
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
                excluded_files: &[],
                should_hash: *should_hash,
            },
        )
        .collect();
    let keys = compute_keys_parallel(receipts, &key_inputs, context);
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
                file_keys: BTreeMap::new(),
                cached_files: 0,
                attributes_files: false,
            },
        )
        .collect())
}

/// Looks up every key concurrently (up to 16 scoped threads), preserving the order of `keys`.
pub(super) fn lookup_keys_parallel(
    store: &dyn TaskReceiptStore,
    keys: &[Option<&str>],
) -> Vec<Option<TaskReceiptEntry>> {
    let look_up = |key: &Option<&str>| key.and_then(|key| store.lookup(key));
    if keys.len() <= 1 {
        return keys.iter().map(look_up).collect();
    }
    let chunk_size = keys.len().div_ceil(MAX_CACHE_WORKERS);
    let mut entries: Vec<Option<TaskReceiptEntry>> = keys.iter().map(|_| None).collect();
    thread::scope(|scope| {
        for (chunk, found) in keys.chunks(chunk_size).zip(entries.chunks_mut(chunk_size)) {
            scope.spawn(move || {
                for (key, slot) in chunk.iter().zip(found) {
                    *slot = look_up(key);
                }
            });
        }
    });
    entries
}

/// Checks each newly ready task against the receipt store at most once per run, applying cached
/// hits immediately while preserving exact `ready` order for tasks that must execute. A narrowed
/// task without a receipt of its own is left with only the test files that have none either.
pub(super) fn serve_cached_receipts(
    prepared: &mut [PreparedTask],
    ready: &[usize],
    file_receipts: Option<&FileReceipts<'_>>,
    checked_cache: &mut [bool],
    progress: &mut RunProgress,
    stream_enabled: bool,
) -> (Vec<usize>, bool) {
    let Some(receipts) = file_receipts else {
        return (ready.to_vec(), false);
    };
    let unchecked: Vec<usize> = ready
        .iter()
        .copied()
        .filter(|&index| !checked_cache.get(index).copied().unwrap_or(false))
        .collect();
    let keys: Vec<Option<&str>> = unchecked
        .iter()
        .map(|&index| prepared[index].receipt_key.as_deref())
        .collect();
    let entries = lookup_keys_parallel(receipts.store, &keys);
    let mut hits = BTreeMap::new();
    for (&index, entry) in unchecked.iter().zip(entries) {
        if let Some(slot) = checked_cache.get_mut(index) {
            *slot = true;
        }
        let task = &mut prepared[index];
        if let Some(entry) = entry {
            progress.counts.cached_files += receipts.files_behind_whole_receipt(index, task);
            hits.insert(index, entry);
            continue;
        }
        receipts.serve_files(index, task);
        if task.cached_files == 0 {
            continue;
        }
        progress.counts.cached_files += task.cached_files;
        let remaining = task.selected_files.len();
        if remaining == 0 {
            hits.insert(
                index,
                TaskReceiptEntry {
                    stdout: None,
                    stderr: None,
                },
            );
        } else {
            stream::emit_cached_files(stream_enabled, &task.id, task.cached_files, remaining);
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
