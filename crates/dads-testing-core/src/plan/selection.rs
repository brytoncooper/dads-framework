//! Task selection, prerequisite expansion, and fallback/uncertainty widening propagation across
//! the unified project dependency graph.

use super::PlanEvidence;
use super::file_widening::WideningBounds;
use crate::execute::{TestingError, message};
use crate::manifest::{DeclaredTask, TestingManifest};
use crate::protocol::ResolvedScope;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// The selected task set together with the widening that produced it: which originally impacted
/// project put each dependent project in scope.
pub(super) struct Selection<'a> {
    pub(super) selected: BTreeSet<&'a str>,
    pub(super) direct_tasks: BTreeSet<&'a str>,
    pub(super) fallback_origins: BTreeMap<&'a str, BTreeSet<&'a str>>,
    pub(super) uncertainty_origins: BTreeMap<&'a str, BTreeSet<&'a str>>,
}

/// The tasks the caller named. An unknown id is a request error, not a widening.
pub(super) fn direct_task_inputs<'a>(
    task_by_id: &BTreeMap<&'a str, &'a DeclaredTask>,
    requested_task_ids: &[String],
) -> Result<BTreeSet<&'a str>, TestingError> {
    let mut direct_tasks = BTreeSet::new();
    for id in requested_task_ids {
        let Some(task) = task_by_id.get(id.as_str()) else {
            return Err(message(format!("Unknown task input {id}.")));
        };
        direct_tasks.insert(task.id.as_str());
    }
    Ok(direct_tasks)
}

pub(super) fn select_tasks<'a>(
    manifest: &'a TestingManifest,
    scope: &ResolvedScope,
    task_by_id: &BTreeMap<&'a str, &'a DeclaredTask>,
    direct_tasks: BTreeSet<&'a str>,
    project_deps: &BTreeMap<&'a str, BTreeSet<&'a str>>,
    bounds: Option<&WideningBounds<'a>>,
    evidence: &mut PlanEvidence<'a>,
) -> Result<Selection<'a>, TestingError> {
    let mut selected: BTreeSet<&'a str> = direct_tasks.iter().copied().collect();
    let mut fallback_origins = BTreeMap::new();
    let mut uncertainty_origins = BTreeMap::new();
    if scope.full_fallback || evidence.full_fallback {
        selected.extend(task_by_id.keys().copied());
    } else if scope.kind == "explicit" {
        if direct_tasks.is_empty() {
            // `--only` with --project/--target/--kind selects all manifest tasks before post-plan filtering.
            selected.extend(task_by_id.keys().copied());
        }
    } else {
        fallback_origins =
            propagate_fallback_dependents(project_deps, &mut evidence.fallback_impacted_projects);
        uncertainty_origins = propagate_fallback_dependents(
            project_deps,
            &mut evidence.uncertainty_impacted_projects,
        );
        let mut runtime_origins = uncertainty_origins.clone();
        let typecheck_uncertainty_origins = propagate_fallback_dependents(
            project_deps,
            &mut evidence.typecheck_uncertainty_impacted_projects,
        );
        for (project, origins) in typecheck_uncertainty_origins {
            uncertainty_origins
                .entry(project)
                .or_default()
                .extend(origins);
        }
        merge_local_uncertainties(evidence, &mut uncertainty_origins);
        for &project in &evidence.local_uncertainty_impacted_projects {
            runtime_origins.entry(project).or_default().insert(project);
        }
        if let Some(bounds) = bounds {
            evidence.widened_files_by_task = bounds.bound_widened_tasks(&runtime_origins, evidence);
        }
        let widened = evidence
            .uncertainty_impacted_projects
            .iter()
            .copied()
            .collect::<Vec<_>>();
        evidence.reachability_impacted_projects.extend(widened);
        let typecheck_widened = evidence
            .typecheck_uncertainty_impacted_projects
            .iter()
            .copied()
            .collect::<Vec<_>>();
        evidence
            .typecheck_reachability_impacted_projects
            .extend(typecheck_widened);
        for task in &manifest.tasks {
            if evidence.should_run(task, scope) {
                selected.insert(task.id.as_str());
            }
        }
    }
    add_prerequisites(task_by_id, &mut selected)?;
    Ok(Selection {
        selected,
        direct_tasks,
        fallback_origins,
        uncertainty_origins,
    })
}

fn merge_local_uncertainties<'a>(
    evidence: &mut PlanEvidence<'a>,
    uncertainty_origins: &mut BTreeMap<&'a str, BTreeSet<&'a str>>,
) {
    for &p in &evidence.local_uncertainty_impacted_projects {
        evidence.uncertainty_impacted_projects.insert(p);
        uncertainty_origins.entry(p).or_default().insert(p);
    }
    for &p in &evidence.typecheck_local_uncertainty_impacted_projects {
        evidence.typecheck_uncertainty_impacted_projects.insert(p);
        uncertainty_origins.entry(p).or_default().insert(p);
    }
}

/// Widens an impacted-project set through the unified project dependency graph (`fallbackDependencies`
/// union resolved cross-project imports) and reports, for every impacted project, which originally
/// impacted projects put it there. A project that was impacted on its own account is its own origin.
fn propagate_fallback_dependents<'a>(
    project_deps: &BTreeMap<&'a str, BTreeSet<&'a str>>,
    impacted: &mut BTreeSet<&'a str>,
) -> BTreeMap<&'a str, BTreeSet<&'a str>> {
    let mut dependents_by_dep: BTreeMap<&'a str, Vec<&'a str>> = BTreeMap::new();
    for (&dependent, deps) in project_deps {
        for &dep in deps {
            dependents_by_dep.entry(dep).or_default().push(dependent);
        }
    }
    let mut origins: BTreeMap<&'a str, BTreeSet<&'a str>> = impacted
        .iter()
        .map(|project| (*project, BTreeSet::from([*project])))
        .collect();
    let mut queue: VecDeque<&'a str> = impacted.iter().copied().collect();
    while let Some(changed_project) = queue.pop_front() {
        let inherited = origins.get(changed_project).cloned().unwrap_or_default();
        let Some(dependents) = dependents_by_dep.get(changed_project) else {
            continue;
        };
        for &candidate in dependents {
            let candidate_origins = origins.entry(candidate).or_default();
            let mut gained_origin = false;
            for origin in &inherited {
                // Every origin must be recorded, so this cannot short-circuit on the first new one.
                gained_origin |= candidate_origins.insert(origin);
            }
            if impacted.insert(candidate) || gained_origin {
                queue.push_back(candidate);
            }
        }
    }
    origins
}

fn add_prerequisites<'a>(
    tasks: &BTreeMap<&'a str, &'a DeclaredTask>,
    selected: &mut BTreeSet<&'a str>,
) -> Result<(), TestingError> {
    let mut queue: VecDeque<&str> = selected.iter().copied().collect();
    while let Some(id) = queue.pop_front() {
        let task = tasks
            .get(id)
            .ok_or_else(|| message(format!("Unknown task {id}.")))?;
        for dependency in &task.depends_on {
            if selected.insert(dependency.as_str()) {
                queue.push_back(dependency);
            }
        }
    }
    Ok(())
}
