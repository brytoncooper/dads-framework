//! Worker thread spawning and unit dispatch for the scheduler loop. Each packed unit becomes one
//! scoped worker thread that hands the unit to the run's `TaskExecutor`.

use super::batch::WorkUnit;
use super::executor::{
    AttributedBatchMember, AttributedBatchOutcome, AttributedBatchRequest, ExecutedTask,
    LocalReadGuard, TaskCommand, TaskExecutionRequest, TaskExecutor,
};
use super::progress::{PreparedTask, TaskStatus};
use super::read_guard::ReadGuardSession;
use super::read_guard_allowlist::TaskReadGuardAllowlist;
use super::results::{executor_missing_result, worker_panic_result};
use super::stream;
use super::vitest_batch::VitestBatchMember;
use super::{LoopContext, LoopState};
use crate::protocol::TaskRunResult;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::thread;

pub(super) enum WorkerOutcome {
    SingleOrArgsBatch {
        result: TaskRunResult,
    },
    AttributedBatch {
        results: Vec<(usize, TaskRunResult)>,
        isolate_for_read_guard: bool,
    },
}

pub(super) struct WorkerCompletion {
    pub(super) worker_id: usize,
    pub(super) indices: Vec<usize>,
    pub(super) outcome: WorkerOutcome,
}

/// The scope worker threads are spawned in and the executor they hand units to.
#[derive(Clone, Copy)]
pub(super) struct WorkerPool<'scope, 'env> {
    pub(super) scope: &'scope thread::Scope<'scope, 'env>,
    pub(super) executor: &'env dyn TaskExecutor,
}

/// Everything one worker thread owns while its unit runs.
struct UnitJob {
    worker_id: usize,
    indices: Vec<usize>,
    command: TaskCommand,
    root: PathBuf,
    guard: Option<LocalReadGuard>,
    sender: mpsc::Sender<WorkerCompletion>,
}

pub(super) fn dispatch_units<'scope>(
    pool: WorkerPool<'scope, '_>,
    prepared: &[PreparedTask],
    units: Vec<WorkUnit>,
    ctx: &LoopContext<'_>,
    sender: &mpsc::Sender<WorkerCompletion>,
    state: &mut LoopState<'scope>,
) {
    for unit in units {
        let worker_id = state.next_worker_id;
        state.next_worker_id += 1;
        let indices: Vec<usize> = match &unit {
            WorkUnit::Single(index) => vec![*index],
            WorkUnit::ArgsBatch { indices, .. } | WorkUnit::VitestBatch { indices, .. } => {
                indices.clone()
            }
        };
        let ids_for_stream: Vec<&str> = indices.iter().map(|&i| prepared[i].id.as_str()).collect();
        stream::emit_start(ctx.stream_enabled, &ids_for_stream);
        for &index in &indices {
            state
                .progress
                .statuses
                .insert(prepared[index].id.clone(), TaskStatus::Running);
        }
        let guard = batch_guard_for_indices(prepared, &indices, ctx.read_guard.as_ref());
        let tasks = executed_tasks(prepared, &indices);
        let (execution, vitest_members) = match unit {
            WorkUnit::Single(index) => (prepared[index].execution.clone(), None),
            WorkUnit::ArgsBatch { execution, .. } => (*execution, None),
            WorkUnit::VitestBatch {
                execution, members, ..
            } => (*execution, Some(members)),
        };
        let job = UnitJob {
            worker_id,
            indices,
            command: TaskCommand::from_execution(execution),
            root: ctx.workspace_root.to_path_buf(),
            guard,
            sender: sender.clone(),
        };
        let worker = match vitest_members {
            None => spawn_task_worker(pool, job, tasks),
            Some(members) => spawn_vitest_worker(pool, job, members, prepared),
        };
        state.workers.insert(worker_id, worker);
    }
}

fn executed_tasks(prepared: &[PreparedTask], indices: &[usize]) -> Vec<ExecutedTask> {
    indices
        .iter()
        .map(|&index| ExecutedTask {
            id: prepared[index].id.clone(),
            receipt_key: prepared[index].receipt_key.clone(),
        })
        .collect()
}

fn batch_guard_for_indices(
    prepared: &[PreparedTask],
    indices: &[usize],
    read_guard: Option<&Arc<ReadGuardSession>>,
) -> Option<LocalReadGuard> {
    let session = read_guard?;
    let allowlists: Vec<&TaskReadGuardAllowlist> = indices
        .iter()
        .filter_map(|&idx| prepared[idx].allowlist.as_ref())
        .collect();
    if allowlists.is_empty() {
        return None;
    }
    Some(LocalReadGuard::new(
        Arc::clone(session),
        TaskReadGuardAllowlist::merge_many(allowlists),
    ))
}

fn spawn_task_worker<'scope>(
    pool: WorkerPool<'scope, '_>,
    job: UnitJob,
    tasks: Vec<ExecutedTask>,
) -> thread::ScopedJoinHandle<'scope, ()> {
    let executor = pool.executor;
    pool.scope.spawn(move || {
        let panic_id = tasks
            .first()
            .map_or_else(String::new, |task| task.id.clone());
        let request = TaskExecutionRequest {
            unit_id: job.worker_id,
            tasks,
            command: job.command,
            workspace_root: &job.root,
            read_guard: job.guard.as_ref(),
        };
        let result =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| executor.execute(request)))
                .unwrap_or_else(|_| worker_panic_result(&panic_id));
        let _ = job.sender.send(WorkerCompletion {
            worker_id: job.worker_id,
            indices: job.indices,
            outcome: WorkerOutcome::SingleOrArgsBatch { result },
        });
    })
}

fn spawn_vitest_worker<'scope>(
    pool: WorkerPool<'scope, '_>,
    job: UnitJob,
    members: Vec<VitestBatchMember>,
    prepared: &[PreparedTask],
) -> thread::ScopedJoinHandle<'scope, ()> {
    let executor = pool.executor;
    let slots: Vec<(usize, String)> = members.iter().map(|m| (m.index, m.id.clone())).collect();
    let public_members = members
        .into_iter()
        .map(|member| AttributedBatchMember {
            receipt_key: prepared[member.index].receipt_key.clone(),
            id: member.id,
            selected_files: member.selected_files,
        })
        .collect();
    pool.scope.spawn(move || {
        let request = AttributedBatchRequest {
            unit_id: job.worker_id,
            members: public_members,
            command: job.command,
            workspace_root: &job.root,
            read_guard: job.guard.as_ref(),
        };
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            executor.execute_attributed_batch(request)
        }));
        let (results, isolate_for_read_guard) = match outcome {
            Ok(outcome) => attribute_to_slots(&slots, outcome),
            Err(_) => (
                slots
                    .iter()
                    .map(|(index, id)| (*index, worker_panic_result(id)))
                    .collect(),
                false,
            ),
        };
        let _ = job.sender.send(WorkerCompletion {
            worker_id: job.worker_id,
            indices: job.indices,
            outcome: WorkerOutcome::AttributedBatch {
                results,
                isolate_for_read_guard,
            },
        });
    })
}

/// Maps executor results back to scheduler slots by task id. A batch the executor asked to isolate
/// is re-run member by member, so its results are not attributed. A member the executor did not
/// report fails closed rather than being left unresolved.
fn attribute_to_slots(
    slots: &[(usize, String)],
    outcome: AttributedBatchOutcome,
) -> (Vec<(usize, TaskRunResult)>, bool) {
    if outcome.isolate_for_read_guard {
        return (Vec::new(), true);
    }
    let mut by_id: BTreeMap<String, TaskRunResult> = BTreeMap::new();
    for result in outcome.results {
        by_id.entry(result.id.clone()).or_insert(result);
    }
    let results = slots
        .iter()
        .map(|(index, id)| {
            let result = by_id
                .remove(id)
                .unwrap_or_else(|| executor_missing_result(id));
            (*index, result)
        })
        .collect();
    (results, false)
}
