//! Bounding a widening to the test files that can observe it.
//!
//! An uncertainty sits on one module, and only the modules that import it (directly or not) can
//! see its effect. A file-narrowed test task therefore widens only the test files that reach an
//! uncertain module. Every step that cannot prove that bound answers `None`, and the task runs
//! whole.

use super::PlanEvidence;
use super::filtering::matches_file_narrowing;
use super::project_graph::ProjectEdges;
use crate::discover_vitest::VITEST_CONFIG_CANDIDATES;
use crate::graph::DependencyGraph;
use crate::manifest::{DeclaredTask, FileNarrowing, ImpactMode, TaskKind, TestingManifest};
use crate::scheduler::workspace_candidate_files;
use crate::scope::{deepest_project_for_path, path_is_inside, path_matches_impact};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// The test files a file-narrowed task runs, split by what selected them.
#[derive(Debug, Clone, Default)]
pub(super) struct NarrowedFiles {
    /// Reached by a proven change, and by no uncertainty.
    pub(super) certain: BTreeSet<String>,
    /// Own or import an uncertain module.
    pub(super) widened: BTreeSet<String>,
}

impl NarrowedFiles {
    pub(super) fn selected(&self) -> Vec<String> {
        self.certain.union(&self.widened).cloned().collect()
    }

    pub(super) fn is_empty(&self) -> bool {
        self.certain.is_empty() && self.widened.is_empty()
    }
}

/// The modules runtime uncertainties sit on, by owning project. A project that is uncertain for a
/// reason no indexed module carries is recorded as unlocated, and is never bounded.
#[derive(Default)]
pub(super) struct UncertaintySites<'a> {
    modules: BTreeMap<&'a str, BTreeSet<String>>,
    unlocated: BTreeSet<&'a str>,
}

impl<'a> UncertaintySites<'a> {
    pub(super) fn record(&mut self, graph: &DependencyGraph, project: &'a str, path: &str) {
        if graph.contains_path(path) {
            self.modules
                .entry(project)
                .or_default()
                .insert(path.to_owned());
        } else {
            self.record_unlocated(project);
        }
    }

    pub(super) fn record_unlocated(&mut self, project: &'a str) {
        self.unlocated.insert(project);
    }

    fn are_located_in(&self, project: &str) -> bool {
        !self.unlocated.contains(project) && self.modules.contains_key(project)
    }
}

pub(super) struct WideningBounds<'a> {
    pub(super) manifest: &'a TestingManifest,
    pub(super) workspace_root: &'a Path,
    pub(super) graph: &'a DependencyGraph,
    pub(super) project_edges: &'a ProjectEdges<'a>,
}

impl<'a> WideningBounds<'a> {
    /// Finds the test files each widened task has to run. `origins` maps every uncertain project
    /// to the projects whose uncertainties reached it. A task left out of the answer runs whole.
    pub(super) fn bound_widened_tasks(
        &self,
        origins: &BTreeMap<&'a str, BTreeSet<&'a str>>,
        evidence: &PlanEvidence<'a>,
    ) -> BTreeMap<&'a str, BTreeSet<String>> {
        let widened: Vec<(&'a DeclaredTask, &'a FileNarrowing)> = self
            .manifest
            .tasks
            .iter()
            .filter(|task| {
                task.kind == TaskKind::Test
                    && task.impact.mode == ImpactMode::Reachability
                    && evidence.is_widened_for_task(task)
            })
            .filter_map(|task| Some((task, task.execution.file_narrowing.as_ref()?)))
            .filter(|(task, _)| {
                origins
                    .get(task.project.as_str())
                    .is_some_and(|origins| self.origins_are_bounded(task, origins, evidence))
            })
            .collect();
        if widened.is_empty() {
            return BTreeMap::new();
        }
        let sites = evidence.uncertainty_sites.modules.values().flatten();
        let reached = self.modules_reaching(sites.cloned().collect());
        let workspace_files = workspace_candidate_files(self.workspace_root);
        widened
            .into_iter()
            .filter_map(|(task, narrowing)| {
                let files = self.widened_files(task, narrowing, &reached, &workspace_files)?;
                Some((task.id.as_str(), files))
            })
            .collect()
    }

    /// Every uncertainty must sit on an indexed module, and only imports may have carried it here.
    fn origins_are_bounded(
        &self,
        task: &DeclaredTask,
        origins: &BTreeSet<&'a str>,
        evidence: &PlanEvidence<'_>,
    ) -> bool {
        let sites = &evidence.uncertainty_sites;
        !origins.is_empty()
            && origins.iter().all(|origin| sites.are_located_in(origin))
            && !self
                .project_edges
                .cross_declared_only_edge(self.manifest, &task.project, origins)
    }

    /// Every module that can observe one of `sites`. A computed import with declared scopes loads
    /// modules no edge names, so reaching one of them reaches its loader.
    fn modules_reaching(&self, mut sites: BTreeSet<String>) -> BTreeSet<String> {
        loop {
            let reached = self.graph.reachability_from(sites.iter().cloned()).paths;
            let loaders: Vec<&String> = self
                .manifest
                .workspace
                .dynamic_import_scopes
                .iter()
                .filter(|(loader, scopes)| {
                    !reached.contains(*loader)
                        && reached
                            .iter()
                            .any(|path| scopes.iter().any(|scope| path_matches_impact(path, scope)))
                })
                .map(|(loader, _)| loader)
                .collect();
            if loaders.is_empty() {
                return reached;
            }
            sites.extend(loaders.into_iter().cloned());
        }
    }

    fn widened_files(
        &self,
        task: &DeclaredTask,
        narrowing: &FileNarrowing,
        reached: &BTreeSet<String>,
        workspace_files: &BTreeSet<String>,
    ) -> Option<BTreeSet<String>> {
        if reached
            .iter()
            .any(|path| self.shapes_every_test_file(task, narrowing, path))
        {
            return None;
        }
        let is_candidate = |path: &str| {
            matches_file_narrowing(path, narrowing)
                && deepest_project_for_path(&self.manifest.projects, path)
                    .is_some_and(|owner| owner.id == task.project)
        };
        self.every_candidate_is_indexed(workspace_files, is_candidate)
            .then(|| {
                reached
                    .iter()
                    .filter(|path| is_candidate(path))
                    .cloned()
                    .collect()
            })
    }

    /// Setup files, declared inputs, and the runner's configuration load into every test file.
    fn shapes_every_test_file(
        &self,
        task: &DeclaredTask,
        narrowing: &FileNarrowing,
        path: &str,
    ) -> bool {
        let is_runner_config = || {
            let (directory, name) = path.rsplit_once('/').unwrap_or((".", path));
            VITEST_CONFIG_CANDIDATES.contains(&name)
                && self.manifest.projects.iter().any(|project| {
                    project.id == task.project && path_is_inside(&project.root, directory)
                })
        };
        narrowing
            .setup_files
            .iter()
            .any(|setup| path_is_inside(path, setup))
            || task
                .impact
                .paths
                .iter()
                .any(|input| path_matches_impact(path, input))
            || is_runner_config()
    }

    /// A test file the graph does not know could import anything, so one is enough to run them
    /// all. Finding no test file at all means the listing cannot be trusted.
    fn every_candidate_is_indexed(
        &self,
        workspace_files: &BTreeSet<String>,
        is_candidate: impl Fn(&str) -> bool,
    ) -> bool {
        let ignored = &self.manifest.workspace.ignore_paths;
        let mut candidates = workspace_files
            .iter()
            .filter(|path| is_candidate(path))
            .filter(|path| {
                !ignored
                    .iter()
                    .any(|pattern| path_matches_impact(path, pattern))
            })
            .filter(|path| self.workspace_root.join(path).is_file())
            .peekable();
        candidates.peek().is_some() && candidates.all(|path| self.graph.contains_path(path))
    }
}
