//! Planning one request: own the changed paths, widen through whatever graph evidence exists,
//! select the tasks that answer, and explain every decision with located evidence.
mod cache_inputs;
pub(crate) mod cache_inputs_helpers;
mod decisions;
mod file_receipts;
mod file_widening;
mod filtering;
mod forward_closure;
mod impacts;
mod module_closure;
pub(crate) mod project_graph;
mod selection;
mod widening;
mod widening_fs;
mod widening_paths;

use crate::boundaries_impact::BoundariesImpact;
use crate::execute::{TestingError, message};
use crate::graph::{DependencyGraph, ReachedEdge};
use crate::manifest::{DeclaredTask, FileNarrowing, ImpactMode, TaskKind, TestingManifest};
use crate::plan_fingerprint::plan_workspace_fingerprint;
use crate::protocol::{PROTOCOL_SCHEMA_VERSION, PlanCounts, PlanIssue, PlanResult, ResolvedScope};
use crate::scheduler::AllowlistBuilder;
use crate::scope::{path_is_inside, path_matches_impact};
use crate::sql_impact::SqlTaskSelection;
use cache_inputs::CacheInputIndex;
use decisions::{DecisionInputs, explain_decisions};
use file_widening::{NarrowedFiles, UncertaintySites, WideningBounds};
use filtering::matches_file_narrowing;
pub(crate) use filtering::{PlanFilters, apply_plan_filters, parse_kind_filter, validate_shard};
use impacts::{
    attach_boundaries_impact, attach_lockfile_impact, attach_sql_impact, attach_tsconfig_impact,
};
use project_graph::{ProjectEdges, unified_project_dependencies};
use selection::{Selection, direct_task_inputs, select_tasks};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use widening::{own_changed_paths, widen_through_graph};

/// What the changed paths and the graph proved, accumulated as the plan is built. The issue list
/// lives here because a decision cites an issue by its index in the emitted list.
#[derive(Default)]
struct PlanEvidence<'a> {
    changed_projects: BTreeSet<&'a str>,
    fallback_impacted_projects: BTreeSet<&'a str>,
    reachability_impacted_projects: BTreeSet<&'a str>,
    uncertainty_impacted_projects: BTreeSet<&'a str>,
    local_uncertainty_impacted_projects: BTreeSet<&'a str>,
    uncertainty_sites: UncertaintySites<'a>,
    /// The test files each bounded widening reaches. A widened task without an entry runs whole.
    widened_files_by_task: BTreeMap<&'a str, BTreeSet<String>>,
    typecheck_reachability_impacted_projects: BTreeSet<&'a str>,
    typecheck_uncertainty_impacted_projects: BTreeSet<&'a str>,
    typecheck_local_uncertainty_impacted_projects: BTreeSet<&'a str>,
    changed_paths_by_project: BTreeMap<&'a str, Vec<String>>,
    reached_paths: BTreeSet<String>,
    reached_paths_by_project: BTreeMap<&'a str, BTreeSet<String>>,
    issue_indexes_by_project: BTreeMap<&'a str, Vec<usize>>,
    full_fallback_issue_indexes: Vec<usize>,
    reached_edges: Vec<ReachedEdge>,
    sql_handled_paths: BTreeSet<String>,
    sql_selected_tasks: BTreeMap<String, SqlTaskSelection>,
    lockfile_handled_paths: BTreeSet<String>,
    lockfile_impacted_packages: BTreeSet<String>,
    lockfile_seeded_modules: Vec<String>,
    tsconfig_handled_paths: BTreeSet<String>,
    tsconfig_impacted_aliases: BTreeSet<String>,
    tsconfig_seeded_modules: Vec<String>,
    boundaries: BoundariesImpact,
    issues: Vec<PlanIssue>,
    full_fallback: bool,
}

impl<'a> PlanEvidence<'a> {
    fn new() -> Self {
        Self::default()
    }

    fn is_widened_for_task(&self, task: &DeclaredTask) -> bool {
        if matches!(task.kind, TaskKind::Test) {
            self.uncertainty_impacted_projects
                .contains(task.project.as_str())
        } else {
            self.typecheck_uncertainty_impacted_projects
                .contains(task.project.as_str())
        }
    }

    /// Whether any part of what `task` runs was selected by an uncertainty rather than a proof.
    fn is_run_widened(&self, task: &DeclaredTask, scope: &ResolvedScope) -> bool {
        self.is_widened_for_task(task)
            && self
                .narrowed_files_for_task(task, scope)
                .is_none_or(|files| !files.widened.is_empty())
    }

    fn is_reachability_impacted_for_task(&self, task: &DeclaredTask) -> bool {
        if matches!(task.kind, TaskKind::Test) {
            self.reachability_impacted_projects
                .contains(task.project.as_str())
        } else {
            self.typecheck_reachability_impacted_projects
                .contains(task.project.as_str())
        }
    }

    fn setup_file_touched(&self, narrowing: &FileNarrowing, scope: &ResolvedScope) -> bool {
        narrowing.setup_files.iter().any(|setup| {
            scope
                .changed_paths
                .iter()
                .any(|changed| changed == setup || path_is_inside(changed, setup))
                || self
                    .reached_paths
                    .iter()
                    .any(|reached| reached == setup || path_is_inside(reached, setup))
        })
    }

    fn reached_files_for_project(&self, project: &str) -> Vec<String> {
        self.reached_paths_by_project
            .get(project)
            .map(|paths| paths.iter().cloned().collect())
            .unwrap_or_default()
    }

    fn has_changed_file_input(&self, task: &DeclaredTask, scope: &ResolvedScope) -> bool {
        self.boundaries.selects(task)
            || task.impact.paths.iter().any(|owned_path| {
                scope.changed_paths.iter().any(|changed_path| {
                    !self.lockfile_handled_paths.contains(changed_path)
                        && !self.tsconfig_handled_paths.contains(changed_path)
                        && path_matches_impact(changed_path, owned_path)
                })
            })
    }

    fn narrowed_files_for_task(
        &self,
        task: &DeclaredTask,
        scope: &ResolvedScope,
    ) -> Option<NarrowedFiles> {
        if self.full_fallback
            || scope.full_fallback
            || scope.kind == "explicit"
            || self.sql_selected_tasks.contains_key(&task.id)
            || self.has_changed_file_input(task, scope)
        {
            return None;
        }
        let narrowing = task.execution.file_narrowing.as_ref()?;
        if self.setup_file_touched(narrowing, scope) {
            return None;
        }
        let widened = if self.is_widened_for_task(task) {
            self.widened_files_by_task.get(task.id.as_str())?.clone()
        } else {
            BTreeSet::new()
        };
        let certain = self
            .reached_files_for_project(&task.project)
            .into_iter()
            .filter(|path| matches_file_narrowing(path, narrowing) && !widened.contains(path))
            .collect();
        Some(NarrowedFiles { certain, widened })
    }

    fn should_run(&self, task: &DeclaredTask, scope: &ResolvedScope) -> bool {
        if self.sql_selected_tasks.contains_key(&task.id) || self.boundaries.selects(task) {
            return true;
        }
        match &task.impact.mode {
            ImpactMode::Always => true,
            ImpactMode::Reachability => {
                if self.has_changed_file_input(task, scope) {
                    return true;
                }
                if let Some(narrowing) = &task.execution.file_narrowing
                    && self.setup_file_touched(narrowing, scope)
                {
                    return true;
                }
                if !self.is_reachability_impacted_for_task(task) {
                    return false;
                }
                if let Some(files) = self.narrowed_files_for_task(task, scope) {
                    return !files.is_empty();
                }
                true
            }
            ImpactMode::Project => self
                .fallback_impacted_projects
                .contains(task.project.as_str()),
            ImpactMode::ChangedFiles => self.has_changed_file_input(task, scope),
        }
    }
}

/// The workspace a plan describes, and the manifest file that declared it. An inline manifest has
/// no file, so no changed path can be an edit to it.
pub(crate) struct PlanWorkspace<'a> {
    pub(crate) root: &'a Path,
    pub(crate) manifest_path: Option<&'a str>,
}

pub(crate) fn build_plan(
    manifest: &TestingManifest,
    workspace: &PlanWorkspace<'_>,
    scope: &ResolvedScope,
    requested_task_ids: &[String],
    filters: &PlanFilters<'_>,
    jobs: Option<u32>,
    graph: Option<&DependencyGraph>,
) -> Result<PlanResult, TestingError> {
    let task_by_id: BTreeMap<&str, &DeclaredTask> = manifest
        .tasks
        .iter()
        .map(|task| (task.id.as_str(), task))
        .collect();
    let direct_tasks = direct_task_inputs(&task_by_id, requested_task_ids)?;
    let kind_filter = parse_kind_filter(filters.task_kinds)?;
    validate_shard(filters.shard)?;
    if matches!(jobs, Some(0)) {
        return Err(message("jobs must be greater than zero."));
    }
    let mut evidence = PlanEvidence::new();
    attach_lockfile_impact(workspace.root, scope, graph, &mut evidence);
    attach_boundaries_impact(manifest, workspace, scope, graph, &mut evidence);
    attach_tsconfig_impact(manifest, workspace.root, scope, graph, &mut evidence);
    own_changed_paths(manifest, scope, &mut evidence);
    attach_sql_impact(manifest, workspace.root, scope, &mut evidence);
    widen_through_graph(
        manifest,
        workspace.root,
        scope,
        graph,
        filters.enforce_declared_reads,
        &mut evidence,
    );
    let nodes = graph.map_or_else(Vec::new, DependencyGraph::materialize_modules);
    let project_deps = unified_project_dependencies(manifest, &nodes);
    let project_edges = ProjectEdges::new(manifest, &nodes, &project_deps);
    let bounds = graph.map(|graph| WideningBounds {
        manifest,
        workspace_root: workspace.root,
        graph,
        project_edges: &project_edges,
    });
    let selection = select_tasks(
        manifest,
        scope,
        &task_by_id,
        direct_tasks,
        &project_deps,
        bounds.as_ref(),
        &mut evidence,
    )?;
    let cache_index = CacheInputIndex::new(
        manifest,
        graph,
        &nodes,
        &project_edges,
        filters.enforce_declared_reads,
    );
    let allowlist_builder = filters.enforce_declared_reads.then(|| {
        AllowlistBuilder::from_graph_parts(manifest, graph.is_some(), &nodes, &project_deps)
    });
    let mut decisions = explain_decisions(&DecisionInputs {
        manifest,
        scope,
        graph,
        task_by_id: &task_by_id,
        evidence: &evidence,
        selection: &selection,
        cache_index: &cache_index,
        allowlist_builder: allowlist_builder.as_ref(),
        explains_file_receipts: filters.explains_file_receipts,
    })?;
    let shard = apply_plan_filters(&mut decisions, &task_by_id, kind_filter.as_deref(), filters);
    let run = decisions
        .iter()
        .filter(|decision| decision.decision == "run")
        .count();
    let skip_proven_unaffected = decisions.len() - run;
    let workspace_fingerprint =
        plan_workspace_fingerprint(workspace.root, &manifest.workspace, &scope.kind);
    Ok(PlanResult {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        scope: ResolvedScope {
            full_fallback: scope.full_fallback || evidence.full_fallback,
            ..scope.clone()
        },
        tasks: decisions,
        issues: evidence.issues,
        complete: true,
        counts: PlanCounts {
            run,
            skip_proven_unaffected,
        },
        shard,
        workspace_fingerprint,
    })
}
