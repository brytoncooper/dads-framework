//! Receipt inputs of each selected test file on its own.
//!
//! A whole-task receipt binds every file under the task's project, so editing any of them re-runs
//! every test file. One test file needs less: the modules the graph proves only its siblings load
//! can be left out of its key. Whatever the graph cannot see stays an input of every file.

use super::PlanEvidence;
use super::cache_inputs::CacheInputIndex;
use super::cache_inputs_helpers::uncacheable_inputs;
use super::forward_closure::{ForwardClosure, WalkRules};
use super::widening_fs::{FS_DIR_PREFIX, is_ambient_dts_path};
use crate::manifest::{DeclaredTask, TaskKind};
use crate::manifest_slice::transitive_prerequisites;
use crate::protocol::{FileCacheInputs, ResolvedScope, TaskFileCacheInputs};
use crate::scope::{path_is_inside, path_matches_impact};
use std::collections::BTreeSet;

impl CacheInputIndex<'_> {
    /// `None` when the task is not cacheable or runs whole.
    pub(super) fn for_selected_files(
        &self,
        task: &DeclaredTask,
        scope: &ResolvedScope,
        evidence: &PlanEvidence<'_>,
        selected_files: &[String],
    ) -> Option<TaskFileCacheInputs> {
        let narrowing = task.execution.file_narrowing.as_ref()?;
        if !task.cache
            || selected_files.is_empty()
            || !self.has_graph
            || self.is_unbounded(task, scope, evidence)
        {
            return None;
        }
        let prerequisites = self.prerequisite_modules(task);
        let separable = self.separable_modules(task);
        let mut files = Vec::with_capacity(selected_files.len());
        for file in selected_files {
            let closure = self.walk_file_closure(&task.project, file, &narrowing.setup_files);
            files.push(
                closure
                    .and_then(|closure| {
                        let modules = prerequisites.as_ref();
                        self.for_file(task, file, closure, modules, &separable)
                    })
                    .unwrap_or_else(|| FileCacheInputs {
                        file: file.clone(),
                        cache_inputs: uncacheable_inputs(),
                        loaded_modules: Vec::new(),
                    }),
            );
        }
        let mut separable_modules: Vec<String> = separable
            .iter()
            .map(|&index| self.nodes[index].path.clone())
            .collect();
        separable_modules.sort();
        Some(TaskFileCacheInputs {
            separable_modules,
            files,
        })
    }

    fn for_file(
        &self,
        task: &DeclaredTask,
        file: &str,
        closure: ForwardClosure,
        prerequisites: Option<&BTreeSet<usize>>,
        separable: &BTreeSet<usize>,
    ) -> Option<FileCacheInputs> {
        // A declared dependency the project also imports is entered by the closures that need it.
        // One nothing imports stands for something the graph cannot see, so every file has it.
        let project_roots = self.project_roots(task, &closure, |dependency| {
            !self.project_edges.is_imported(&task.project, dependency)
        })?;
        let module_closure =
            prerequisites.and_then(|modules| self.module_closure_with(task, &closure, modules));
        let visited = closure.visited_nodes.clone();
        let setup_files = task
            .execution
            .file_narrowing
            .as_ref()
            .map_or(&[][..], |narrowing| narrowing.setup_files.as_slice());
        let cache_inputs =
            self.bind_closure(task, setup_files, closure, project_roots, module_closure);
        let mut loaded_modules: Vec<String> = separable
            .iter()
            .filter(|index| {
                visited.contains(index)
                    || cache_inputs
                        .impact_paths
                        .iter()
                        .any(|input| path_matches_impact(&self.nodes[**index].path, input))
            })
            .map(|&index| self.nodes[index].path.clone())
            .collect();
        loaded_modules.sort();
        Some(FileCacheInputs {
            file: file.to_owned(),
            cache_inputs,
            loaded_modules,
        })
    }

    /// The modules of the task's project that are inputs of only the test files loading them:
    /// indexed code that neither the runner's configuration nor a build step can pick up.
    fn separable_modules(&self, task: &DeclaredTask) -> BTreeSet<usize> {
        let builds_from_project =
            transitive_prerequisites(&self.tasks_by_id, task).is_none_or(|prerequisites| {
                prerequisites.iter().any(|prerequisite| {
                    prerequisite.project == task.project
                        && matches!(prerequisite.kind, TaskKind::Build | TaskKind::Custom)
                })
            });
        let Some(project) = self.projects_by_id.get(task.project.as_str()) else {
            return BTreeSet::new();
        };
        if builds_from_project {
            return BTreeSet::new();
        }
        let configuration = (0..self.nodes.len())
            .filter(|&index| {
                let path = &self.nodes[index].path;
                let directory = path
                    .rsplit_once('/')
                    .map_or(".", |(directory, _)| directory);
                is_configuration_module(path)
                    && (path_is_inside(directory, &project.root)
                        || path_is_inside(&project.root, directory))
            })
            .collect();
        let rules = WalkRules {
            blocking_paths: &self.file_blocking_paths,
            follows_reads: true,
        };
        let Some(configuration) = self.walk_from_seeds(configuration, rules) else {
            return BTreeSet::new();
        };
        self.nodes_by_project
            .get(task.project.as_str())
            .into_iter()
            .flatten()
            .copied()
            .filter(|index| {
                let path = &self.nodes[*index].path;
                !configuration.visited_nodes.contains(index)
                    && !path.starts_with(FS_DIR_PREFIX)
                    && !path.split('/').any(|segment| segment == "__mocks__")
                    && !is_ambient_dts_path(path)
                    && !is_configuration_module(path)
            })
            .collect()
    }
}

fn is_configuration_module(path: &str) -> bool {
    path.rsplit('/')
        .next()
        .is_some_and(|name| name.contains(".config.") || name.contains(".workspace."))
}
