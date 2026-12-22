//! Why each declared task runs or is skipped. The reason is chosen from the strongest evidence
//! that applies, and the same evidence is turned into the located causes the decision cites.
use super::cache_inputs::CacheInputIndex;
use super::file_widening::NarrowedFiles;
use super::{PlanEvidence, Selection};
use crate::execute::{TestingError, message};
use crate::graph::DependencyGraph;
use crate::manifest::{DeclaredTask, ImpactMode, TestingManifest, task_order};
use crate::protocol::{ResolvedScope, TaskDecision};
use crate::scheduler::{AllowlistBuilder, should_guard_task};
use crate::task_causes::CauseEvidence;
use std::collections::BTreeMap;

pub(super) struct DecisionInputs<'a> {
    pub(super) manifest: &'a TestingManifest,
    pub(super) scope: &'a ResolvedScope,
    pub(super) graph: Option<&'a DependencyGraph>,
    pub(super) task_by_id: &'a BTreeMap<&'a str, &'a DeclaredTask>,
    pub(super) evidence: &'a PlanEvidence<'a>,
    pub(super) selection: &'a Selection<'a>,
    pub(super) cache_index: &'a CacheInputIndex<'a>,
    pub(super) allowlist_builder: Option<&'a AllowlistBuilder<'a>>,
    pub(super) explains_file_receipts: bool,
}

pub(super) fn explain_decisions(
    inputs: &DecisionInputs<'_>,
) -> Result<Vec<TaskDecision>, TestingError> {
    let manifest = inputs.manifest;
    let scope = inputs.scope;
    let graph = inputs.graph;
    let task_by_id = inputs.task_by_id;
    let evidence = inputs.evidence;
    let selection = inputs.selection;
    let cache_index = inputs.cache_index;
    let allowlist_builder = inputs.allowlist_builder;
    let causes = CauseEvidence {
        manifest,
        graph,
        selected: &selection.selected,
        changed_paths: &scope.changed_paths,
        changed_paths_by_project: &evidence.changed_paths_by_project,
        issue_indexes_by_project: &evidence.issue_indexes_by_project,
        full_fallback_issue_indexes: &evidence.full_fallback_issue_indexes,
        fallback_origins: &selection.fallback_origins,
        uncertainty_origins: &selection.uncertainty_origins,
        reached_edges: &evidence.reached_edges,
        sql_selected_tasks: &evidence.sql_selected_tasks,
        lockfile_handled_paths: &evidence.lockfile_handled_paths,
        tsconfig_handled_paths: &evidence.tsconfig_handled_paths,
        boundaries: &evidence.boundaries,
    };
    let mut decisions = Vec::new();
    for id in task_order(&manifest.tasks)? {
        let task = task_by_id
            .get(id.as_str())
            .ok_or_else(|| message(format!("Unknown task {id}.")))?;
        let _declared_kind = &task.kind;
        let run = selection.selected.contains(id.as_str());
        let (reason, confidence, widened) =
            decision_reason(manifest, scope, evidence, selection, &causes, task);
        let reached_files = if run
            && task.impact.mode == ImpactMode::Reachability
            && !widened
            && !scope.full_fallback
            && !evidence.full_fallback
        {
            evidence.reached_files_for_project(&task.project)
        } else {
            Vec::new()
        };
        let narrowed = if run && task.impact.mode == ImpactMode::Reachability {
            evidence
                .narrowed_files_for_task(task, scope)
                .unwrap_or_default()
        } else {
            NarrowedFiles::default()
        };
        let selected_files = narrowed.selected();
        let cache_inputs =
            run.then(|| cache_index.for_task(task, scope, evidence, &selected_files));
        let file_cache_inputs = inputs
            .explains_file_receipts
            .then(|| cache_index.for_selected_files(task, scope, evidence, &selected_files))
            .flatten();
        let read_guard_allowlist = allowlist_builder.and_then(|builder| {
            (run && should_guard_task(&task.kind, &task.execution))
                .then(|| builder.for_task_parts(task, &selected_files, cache_inputs.as_ref()))
        });
        decisions.push(TaskDecision {
            decision: if run {
                "run".into()
            } else {
                "skip-proven-unaffected".into()
            },
            reason: reason.to_owned(),
            confidence: confidence.to_owned(),
            widened,
            project: task.project.clone(),
            causes: causes.for_task(task, reason),
            reached_files,
            selected_files,
            certain_files: narrowed.certain.into_iter().collect(),
            widened_files: narrowed.widened.into_iter().collect(),
            cache_inputs,
            file_cache_inputs,
            read_guard_allowlist,
            id,
        });
    }
    Ok(decisions)
}

/// The reason, its confidence, and whether the selection was widened past proven impact. The
/// branches are ordered strongest evidence first: an explicit request outranks a proof, a proof
/// outranks a widening, and "proven-unaffected" is what is left when nothing selected the task.
fn decision_reason(
    manifest: &TestingManifest,
    scope: &ResolvedScope,
    evidence: &PlanEvidence<'_>,
    selection: &Selection<'_>,
    causes: &CauseEvidence<'_>,
    task: &DeclaredTask,
) -> (&'static str, &'static str, bool) {
    let id = task.id.as_str();
    let run = selection.selected.contains(id);
    if selection.direct_tasks.contains(id) {
        return ("direct-task-input", "explicit", false);
    }
    if scope.kind == "explicit" && run {
        return ("direct-task-input", "explicit", false);
    }
    if scope.full_fallback || evidence.full_fallback {
        return ("full-fallback", "conservative", false);
    }
    if task.impact.mode == ImpactMode::Always {
        return ("impact-always", "explicit", false);
    }
    if run
        && (evidence.boundaries.selects(task)
            || matches!(
                task.impact.mode,
                ImpactMode::ChangedFiles | ImpactMode::Reachability
            ) && causes.has_changed_file_input(task))
    {
        return ("changed-file-input", "explicit", false);
    }
    if run && task.impact.mode == ImpactMode::Reachability && evidence.is_run_widened(task, scope) {
        return ("graph-uncertainty-project-fallback", "conservative", true);
    }
    if run
        && let Some(sql_sel) = evidence.sql_selected_tasks.get(id)
        && !evidence.is_reachability_impacted_for_task(task)
    {
        return (sql_sel.reason, sql_sel.confidence, sql_sel.widened);
    }
    if manifest.tasks.iter().any(|candidate| {
        candidate
            .depends_on
            .iter()
            .any(|dependency| dependency == id)
            && selection.selected.contains(candidate.id.as_str())
    }) && !evidence
        .fallback_impacted_projects
        .contains(task.project.as_str())
        && !evidence.is_reachability_impacted_for_task(task)
        && !evidence.sql_selected_tasks.contains_key(id)
    {
        return ("selected-prerequisite", "dependency", false);
    }
    if run
        && task.impact.mode == ImpactMode::Reachability
        && evidence.changed_projects.contains(task.project.as_str())
    {
        return ("graph-changed-export", "graph-symbol-derived", false);
    }
    if run && task.impact.mode == ImpactMode::Reachability {
        return ("graph-symbol-importer", "graph-symbol-derived", false);
    }
    if run
        && evidence
            .fallback_impacted_projects
            .contains(task.project.as_str())
    {
        return ("changed-owned-project", "conservative", false);
    }
    ("proven-unaffected", "proven", false)
}
