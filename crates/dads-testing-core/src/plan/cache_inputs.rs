//! Planner-owned task receipt cache input closure.
//!
//! Computes the exact set of workspace roots, impact path declarations, and extra files that can
//! affect a runnable task while the planner still holds the language dependency graph, failing
//! closed (`cacheable = false`) whenever closure soundness cannot be guaranteed.

use super::PlanEvidence;
use super::cache_inputs_helpers::{
    expand_project_dependency_roots, is_closure_breaking_uncertainty, is_ignored_path,
    snapshot_pattern_globs, uncacheable_inputs,
};
use super::forward_closure::ForwardClosure;
use super::module_closure::blocks_compiler;
use super::project_graph::ProjectEdges;
use super::widening_fs::{FS_DIR_PREFIX, is_ambient_dts_path};
use crate::graph::{DependencyGraph, ModuleNode};
use crate::manifest::{DeclaredTask, ImpactMode, Project, TaskKind, TestingManifest};
use crate::protocol::{ResolvedScope, TaskCacheInputs, TaskModuleClosure};
use crate::scope::{deepest_project_for_path, path_is_inside};
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub(super) struct CacheInputIndex<'a> {
    pub(super) manifest: &'a TestingManifest,
    pub(super) projects_by_id: BTreeMap<&'a str, &'a Project>,
    pub(super) tasks_by_id: BTreeMap<&'a str, &'a DeclaredTask>,
    pub(super) project_edges: &'a ProjectEdges<'a>,
    pub(super) has_graph: bool,
    pub(super) nodes: &'a [ModuleNode],
    pub(super) node_by_path: HashMap<&'a str, usize>,
    pub(super) nodes_by_project: BTreeMap<&'a str, Vec<usize>>,
    owner_by_node: Vec<Option<&'a str>>,
    pub(super) blocking_uncertainties_by_path: BTreeSet<String>,
    /// The blocking paths of one test file on its own. Enforced read guarding does not lift any:
    /// files sharing a process share an allowlist, so it cannot say which file read what.
    pub(super) file_blocking_paths: BTreeSet<String>,
    /// The blocking subset that also hides a module from a compiler.
    pub(super) compiler_blocking_paths: BTreeSet<String>,
    pub(super) unindexed_blocking_projects: BTreeSet<&'a str>,
    pub(super) ambient_dts_files: Vec<String>,
}

impl<'a> CacheInputIndex<'a> {
    pub(super) fn new(
        manifest: &'a TestingManifest,
        graph: Option<&DependencyGraph>,
        nodes: &'a [ModuleNode],
        project_edges: &'a ProjectEdges<'a>,
        enforce_declared_reads: bool,
    ) -> Self {
        let projects_by_id: BTreeMap<&'a str, &'a Project> = manifest
            .projects
            .iter()
            .map(|project| (project.id.as_str(), project))
            .collect();
        let mut node_by_path = HashMap::with_capacity(nodes.len());
        let mut nodes_by_project: BTreeMap<&'a str, Vec<usize>> = BTreeMap::new();
        let mut owner_by_node = Vec::with_capacity(nodes.len());
        let mut ambient_dts_files = Vec::new();
        for (idx, node) in nodes.iter().enumerate() {
            node_by_path.insert(node.path.as_str(), idx);
            if is_ambient_dts_path(&node.path) {
                ambient_dts_files.push(node.path.clone());
            }
            let ignored = is_ignored_path(&node.path, &manifest.workspace.ignore_paths);
            let owner = if ignored {
                None
            } else {
                deepest_project_for_path(&manifest.projects, &node.path).map(|p| p.id.as_str())
            };
            owner_by_node.push(owner);
            if let Some(proj_id) = owner {
                nodes_by_project.entry(proj_id).or_default().push(idx);
            }
        }
        let mut blocking_uncertainties_by_path = BTreeSet::new();
        let mut file_blocking_paths = BTreeSet::new();
        let mut compiler_blocking_paths = BTreeSet::new();
        let mut unindexed_blocking_projects = BTreeSet::new();
        if let Some(graph) = graph {
            for uncertainty in graph.uncertainties() {
                let scopes = &manifest.workspace.dynamic_import_scopes;
                if is_closure_breaking_uncertainty(&uncertainty, scopes, false) {
                    file_blocking_paths.insert(uncertainty.path.clone());
                }
                if !is_closure_breaking_uncertainty(&uncertainty, scopes, enforce_declared_reads) {
                    continue;
                }
                if !node_by_path.contains_key(uncertainty.path.as_str())
                    && let Some(owner) =
                        deepest_project_for_path(&manifest.projects, &uncertainty.path)
                {
                    unindexed_blocking_projects.insert(owner.id.as_str());
                }
                if blocks_compiler(&uncertainty, nodes, &node_by_path) {
                    compiler_blocking_paths.insert(uncertainty.path.clone());
                }
                blocking_uncertainties_by_path.insert(uncertainty.path);
            }
        }
        Self {
            manifest,
            projects_by_id,
            tasks_by_id: manifest
                .tasks
                .iter()
                .map(|task| (task.id.as_str(), task))
                .collect(),
            project_edges,
            has_graph: graph.is_some(),
            nodes,
            node_by_path,
            nodes_by_project,
            owner_by_node,
            blocking_uncertainties_by_path,
            file_blocking_paths,
            compiler_blocking_paths,
            unindexed_blocking_projects,
            ambient_dts_files,
        }
    }

    pub(super) fn for_task(
        &self,
        task: &DeclaredTask,
        scope: &ResolvedScope,
        evidence: &PlanEvidence<'_>,
        selected_files: &[String],
    ) -> TaskCacheInputs {
        if self.is_unbounded(task, scope, evidence) {
            return uncacheable_inputs();
        }
        let setup_files: &[String] = task
            .execution
            .file_narrowing
            .as_ref()
            .map_or(&[], |narrowing| narrowing.setup_files.as_slice());
        if selected_files
            .iter()
            .chain(setup_files.iter())
            .any(|path| self.blocking_uncertainties_by_path.contains(path))
        {
            return uncacheable_inputs();
        }
        let Some(closure) = self.walk_forward_closure(&task.project, selected_files, setup_files)
        else {
            return uncacheable_inputs();
        };
        let module_closure = self.module_closure(task, &closure);
        let Some(project_roots) = self.project_roots(task, &closure, |_| true) else {
            return uncacheable_inputs();
        };
        self.bind_closure(task, setup_files, closure, project_roots, module_closure)
    }

    /// Whether nothing can bound what `task` depends on.
    pub(super) fn is_unbounded(
        &self,
        task: &DeclaredTask,
        scope: &ResolvedScope,
        evidence: &PlanEvidence<'_>,
    ) -> bool {
        task.impact.mode == ImpactMode::Always
            || (scope.full_fallback && scope.kind != "all")
            || evidence.full_fallback
            || ((task.impact.mode == ImpactMode::Reachability || scope.kind == "all")
                && !self.has_graph)
            || !self.projects_by_id.contains_key(task.project.as_str())
    }

    /// The roots of every project `closure` enters and of what those depend on. The owner's own
    /// `fallbackDependencies` count only when `binds_owner_fallback` accepts them.
    pub(super) fn project_roots(
        &self,
        task: &DeclaredTask,
        closure: &ForwardClosure,
        binds_owner_fallback: impl Fn(&str) -> bool,
    ) -> Option<BTreeSet<String>> {
        let mut seed_projects = BTreeSet::from([task.project.as_str()]);
        for &node_idx in &closure.visited_nodes {
            if let Some(owner) = self.owner_by_node[node_idx] {
                seed_projects.insert(owner);
            }
        }
        expand_project_dependency_roots(
            &self.projects_by_id,
            self.project_edges.unified,
            &seed_projects,
            task.project.as_str(),
            closure.using_full_project || !self.has_graph,
            binds_owner_fallback,
        )
    }

    pub(super) fn bind_closure(
        &self,
        task: &DeclaredTask,
        setup_files: &[String],
        closure: ForwardClosure,
        project_roots: BTreeSet<String>,
        module_closure: Option<TaskModuleClosure>,
    ) -> TaskCacheInputs {
        let mut impact_paths = self.collect_impact_paths(task, closure.dynamic_scope_paths);
        for dir in closure.file_read_dirs {
            if !project_roots.iter().any(|root| path_is_inside(&dir, root)) {
                impact_paths.insert(dir);
            }
        }
        let mut extra_files: BTreeSet<String> = setup_files.iter().cloned().collect();
        for &node_idx in &closure.visited_nodes {
            let path = &self.nodes[node_idx].path;
            if path.starts_with(FS_DIR_PREFIX) {
                continue;
            }
            if !project_roots.iter().any(|root| path_is_inside(path, root)) {
                extra_files.insert(path.clone());
            }
        }
        if task.kind == TaskKind::Typecheck {
            for dts in &self.ambient_dts_files {
                if !project_roots.iter().any(|root| path_is_inside(dts, root)) {
                    extra_files.insert(dts.clone());
                }
            }
        }
        for path in closure.file_read_targets {
            if !project_roots.iter().any(|root| path_is_inside(&path, root)) {
                extra_files.insert(path);
            }
        }
        TaskCacheInputs {
            cacheable: true,
            project_roots: project_roots.into_iter().collect(),
            impact_paths: impact_paths.into_iter().collect(),
            extra_files: extra_files.into_iter().collect(),
            module_closure,
        }
    }

    fn collect_impact_paths(
        &self,
        task: &DeclaredTask,
        mut dynamic_scope_paths: BTreeSet<String>,
    ) -> BTreeSet<String> {
        let mut impact_paths: BTreeSet<String> = task.impact.paths.iter().cloned().collect();
        impact_paths.append(&mut dynamic_scope_paths);
        if task.sql_impact.is_some()
            && let Some(sql) = &self.manifest.workspace.sql
        {
            for root in &sql.migration_roots {
                let trimmed = if root == "." {
                    "."
                } else {
                    root.trim_end_matches('/')
                };
                if !trimmed.is_empty() {
                    impact_paths.insert(trimmed.to_owned());
                }
            }
            for pattern in &sql.snapshot_patterns {
                for glob in snapshot_pattern_globs(&pattern.prefix, &pattern.suffix) {
                    impact_paths.insert(glob);
                }
            }
        }
        impact_paths
    }
}
