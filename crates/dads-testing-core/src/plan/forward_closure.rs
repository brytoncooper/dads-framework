//! Walking the module graph forward from the files a task starts at, to everything they load.

use super::cache_inputs::CacheInputIndex;
use super::cache_inputs_helpers::{collect_seed_modules, is_ignored_path};
use super::widening_fs::FS_DIR_PREFIX;
use crate::graph::ImportKind;
use crate::scope::{path_is_inside, path_matches_impact};
use std::collections::{BTreeSet, VecDeque};

pub(super) struct ForwardClosure {
    pub(super) visited_nodes: BTreeSet<usize>,
    pub(super) dynamic_scope_paths: BTreeSet<String>,
    pub(super) file_read_targets: BTreeSet<String>,
    pub(super) file_read_dirs: BTreeSet<String>,
    pub(super) using_full_project: bool,
}

/// How far a forward walk may go before it has to give up.
#[derive(Clone, Copy)]
pub(super) struct WalkRules<'r> {
    /// Modules whose imports cannot be enumerated.
    pub(super) blocking_paths: &'r BTreeSet<String>,
    /// Whether a module that is read, globbed, or spawned is walked like an imported one. Only
    /// needed when the project's files are not all inputs anyway.
    pub(super) follows_reads: bool,
}

impl CacheInputIndex<'_> {
    pub(super) fn walk_forward_closure(
        &self,
        project_id: &str,
        selected_files: &[String],
        setup_files: &[String],
    ) -> Option<ForwardClosure> {
        if !self.has_graph {
            return Some(ForwardClosure {
                visited_nodes: BTreeSet::new(),
                dynamic_scope_paths: BTreeSet::new(),
                file_read_targets: BTreeSet::new(),
                file_read_dirs: BTreeSet::new(),
                using_full_project: true,
            });
        }
        let (seeds, using_full_project) = collect_seed_modules(
            &self.node_by_path,
            &self.nodes_by_project,
            project_id,
            selected_files,
            setup_files,
        );
        if using_full_project && self.unindexed_blocking_projects.contains(project_id) {
            return None;
        }
        let rules = WalkRules {
            blocking_paths: &self.blocking_uncertainties_by_path,
            follows_reads: false,
        };
        let mut closure = self.walk_from_seeds(seeds, rules)?;
        closure.using_full_project = using_full_project;
        Some(closure)
    }

    /// Everything one test file loads or reads, together with the setup files loaded before it.
    pub(super) fn walk_file_closure(
        &self,
        project_id: &str,
        file: &String,
        setup_files: &[String],
    ) -> Option<ForwardClosure> {
        let (seeds, using_full_project) = collect_seed_modules(
            &self.node_by_path,
            &self.nodes_by_project,
            project_id,
            std::slice::from_ref(file),
            setup_files,
        );
        let rules = WalkRules {
            blocking_paths: &self.file_blocking_paths,
            follows_reads: true,
        };
        (!using_full_project)
            .then(|| self.walk_from_seeds(seeds, rules))
            .flatten()
    }

    /// Follows every import from `seeds`. `None` when the walk reaches a blocking module.
    pub(super) fn walk_from_seeds(
        &self,
        seeds: Vec<usize>,
        rules: WalkRules<'_>,
    ) -> Option<ForwardClosure> {
        let blocking_paths = rules.blocking_paths;
        let mut visited_nodes = BTreeSet::new();
        let mut queue = VecDeque::new();
        for idx in seeds {
            if visited_nodes.insert(idx) {
                queue.push_back(idx);
            }
        }
        let mut dynamic_scope_paths = BTreeSet::new();
        let mut file_read_targets = BTreeSet::new();
        let mut file_read_dirs = BTreeSet::new();
        while let Some(node_idx) = queue.pop_front() {
            let node = &self.nodes[node_idx];
            if let Some(dir) = node.path.strip_prefix(FS_DIR_PREFIX) {
                if !dir.is_empty() {
                    dynamic_scope_paths.insert(dir.to_owned());
                }
                if rules.follows_reads {
                    if dir.is_empty() {
                        return None;
                    }
                    self.enqueue_directory(dir, &mut visited_nodes, &mut queue);
                }
                continue;
            }
            if blocking_paths.contains(&node.path) {
                return None;
            }
            if let Some(prefixes) = self
                .manifest
                .workspace
                .dynamic_import_scopes
                .get(&node.path)
            {
                for prefix in prefixes {
                    dynamic_scope_paths.insert(prefix.clone());
                }
                for (candidate_idx, candidate) in self.nodes.iter().enumerate() {
                    if !visited_nodes.contains(&candidate_idx)
                        && prefixes
                            .iter()
                            .any(|prefix| path_matches_impact(&candidate.path, prefix))
                        && visited_nodes.insert(candidate_idx)
                    {
                        queue.push_back(candidate_idx);
                    }
                }
            }
            for imp in &node.imports {
                let Some(target) = imp.resolved_path.as_deref() else {
                    continue;
                };
                if is_ignored_path(target, &self.manifest.workspace.ignore_paths) {
                    continue;
                }
                if imp.kind == ImportKind::FileRead {
                    if let Some(dir) = target.strip_suffix('/') {
                        file_read_dirs.insert(dir.to_owned());
                        if rules.follows_reads {
                            self.enqueue_directory(dir, &mut visited_nodes, &mut queue);
                        }
                    } else {
                        if rules.follows_reads
                            && let Some(&index) = self.node_by_path.get(target)
                            && visited_nodes.insert(index)
                        {
                            queue.push_back(index);
                        }
                        file_read_targets.insert(target.to_owned());
                    }
                    continue;
                }
                if blocking_paths.contains(target) {
                    return None;
                }
                if let Some(&target_idx) = self.node_by_path.get(target)
                    && visited_nodes.insert(target_idx)
                {
                    queue.push_back(target_idx);
                }
            }
        }
        Some(ForwardClosure {
            visited_nodes,
            dynamic_scope_paths,
            file_read_targets,
            file_read_dirs,
            using_full_project: false,
        })
    }

    fn enqueue_directory(
        &self,
        directory: &str,
        visited_nodes: &mut BTreeSet<usize>,
        queue: &mut VecDeque<usize>,
    ) {
        for (index, node) in self.nodes.iter().enumerate() {
            if path_is_inside(&node.path, directory) && visited_nodes.insert(index) {
                queue.push_back(index);
            }
        }
    }
}
