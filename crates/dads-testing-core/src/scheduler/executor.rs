//! The seam directly beneath the scheduler: how one dispatched work unit actually runs.
//!
//! The scheduler owns everything above this line — DAG readiness, blocking, job slots, batch
//! packing, receipt lookups and uploads, streaming, and batch isolation. A `TaskExecutor` owns
//! only "run this command for these tasks and say what happened". `LocalProcessExecutor` runs the
//! command as a child process in the workspace; another executor (for example a remote one) plugs
//! into the same scheduler and the same `TaskReceiptStore` pipeline by implementing this trait.

use super::read_guard::ReadGuardSession;
use super::vitest_batch::{VitestBatchMember, execute_vitest_batch};
use super::worker::execute_task;
use crate::manifest::TaskExecution;
use crate::protocol::{ReadGuardMode, TaskReadGuardAllowlist, TaskRunResult};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

/// Runs dispatched work units for the scheduler. Called concurrently from worker threads, one call
/// per unit, so implementations must be `Sync`. A panic inside a call is caught by the scheduler
/// and reported as a failed task, never propagated.
pub trait TaskExecutor: Sync {
    /// Runs one command on behalf of `request.tasks` (one task, or an args batch whose tasks share
    /// the merged command) and reports a single outcome that the scheduler applies to every task.
    fn execute(&self, request: TaskExecutionRequest<'_>) -> TaskRunResult;

    /// Runs one command on behalf of several narrowed Vitest tasks and attributes an outcome to
    /// each member. Results are matched back to members by `TaskRunResult::id`; a member with no
    /// result is recorded as failed.
    fn execute_attributed_batch(
        &self,
        request: AttributedBatchRequest<'_>,
    ) -> AttributedBatchOutcome;
}

/// The command a work unit runs: the executable, its arguments, the workspace-relative working
/// directory, whether it runs through the platform shell, and its extra environment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskCommand {
    pub executable: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub shell: bool,
    pub env: BTreeMap<String, String>,
}

impl TaskCommand {
    pub(super) fn from_execution(execution: TaskExecution) -> Self {
        Self {
            executable: execution.executable,
            args: execution.args,
            cwd: execution.cwd,
            shell: execution.shell,
            env: execution.env,
        }
    }

    /// Narrowing and batching settings were consumed by the scheduler when it built this command,
    /// so the process runner never reads them.
    fn into_execution(self) -> TaskExecution {
        TaskExecution {
            executable: self.executable,
            args: self.args,
            cwd: self.cwd,
            shell: self.shell,
            env: self.env,
            file_narrowing: None,
            batch: None,
        }
    }
}

/// One task a unit runs for, with its content-addressed receipt key when caching computed one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecutedTask {
    pub id: String,
    pub receipt_key: Option<String>,
}

/// A single task, or an args batch of tasks sharing one merged command.
pub struct TaskExecutionRequest<'a> {
    /// Unique per dispatched unit within one run; names per-unit temporary files.
    pub unit_id: usize,
    /// The tasks this unit runs for, in plan order. The first names the reported outcome.
    pub tasks: Vec<ExecutedTask>,
    pub command: TaskCommand,
    pub workspace_root: &'a Path,
    /// Present when runtime read guarding applies to this unit.
    pub read_guard: Option<&'a LocalReadGuard>,
}

/// One narrowed Vitest task inside an attributed batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttributedBatchMember {
    pub id: String,
    pub receipt_key: Option<String>,
    /// Workspace-relative test files this member selected.
    pub selected_files: Vec<String>,
}

/// Several narrowed Vitest tasks run as one invocation and attributed per member.
pub struct AttributedBatchRequest<'a> {
    /// Unique per dispatched unit within one run; names per-unit temporary files.
    pub unit_id: usize,
    pub members: Vec<AttributedBatchMember>,
    /// The shared command, before per-member files and reporter arguments are appended.
    pub command: TaskCommand,
    pub workspace_root: &'a Path,
    /// Present when runtime read guarding applies to this unit.
    pub read_guard: Option<&'a LocalReadGuard>,
}

/// Per-member results of an attributed batch. `isolate_for_read_guard` asks the scheduler to
/// re-run every member alone because enforced read guarding could not attribute a violation.
pub struct AttributedBatchOutcome {
    pub results: Vec<TaskRunResult>,
    pub isolate_for_read_guard: bool,
}

/// The runtime read guard bound to one unit: the run's guard session and the unit's merged
/// allowlist. Only the local process executor can install the hook; other executors can read the
/// mode and allowlist to enforce an equivalent policy themselves.
pub struct LocalReadGuard {
    session: Arc<ReadGuardSession>,
    allowlist: TaskReadGuardAllowlist,
}

impl LocalReadGuard {
    pub(super) fn new(session: Arc<ReadGuardSession>, allowlist: TaskReadGuardAllowlist) -> Self {
        Self { session, allowlist }
    }

    pub fn mode(&self) -> ReadGuardMode {
        self.session.mode()
    }

    pub fn allowlist(&self) -> &TaskReadGuardAllowlist {
        &self.allowlist
    }
}

/// Runs every unit as a child process inside the workspace: streamed output captured under a fixed
/// byte budget, the read-guard hook installed when requested, and Vitest batches attributed from
/// the JSON report.
#[derive(Debug, Clone, Copy, Default)]
pub struct LocalProcessExecutor;

impl TaskExecutor for LocalProcessExecutor {
    fn execute(&self, request: TaskExecutionRequest<'_>) -> TaskRunResult {
        let id = request
            .tasks
            .into_iter()
            .next()
            .map_or_else(String::new, |task| task.id);
        let guard = request
            .read_guard
            .map(|guard| (guard.session.as_ref(), &guard.allowlist, request.unit_id));
        execute_task(
            id,
            request.command.into_execution(),
            request.workspace_root.to_path_buf(),
            guard,
        )
    }

    fn execute_attributed_batch(
        &self,
        request: AttributedBatchRequest<'_>,
    ) -> AttributedBatchOutcome {
        let members = request
            .members
            .into_iter()
            .enumerate()
            .map(|(index, member)| VitestBatchMember {
                index,
                id: member.id,
                receipt_key: member.receipt_key,
                selected_files: member.selected_files,
            })
            .collect();
        let guard = request
            .read_guard
            .map(|guard| (guard.session.as_ref(), &guard.allowlist));
        let (results, isolate_for_read_guard) = execute_vitest_batch(
            request.unit_id,
            request.command.into_execution(),
            members,
            request.workspace_root.to_path_buf(),
            guard,
        );
        AttributedBatchOutcome {
            results: results.into_iter().map(|(_, result)| result).collect(),
            isolate_for_read_guard,
        }
    }
}
