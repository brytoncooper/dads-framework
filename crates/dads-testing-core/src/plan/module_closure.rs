//! What a proven module closure imports, recorded so a receipt key can bind to only the tsconfig
//! aliases and lockfile packages that closure can reach.

use super::cache_inputs::CacheInputIndex;
use super::forward_closure::{ForwardClosure, WalkRules};
use super::widening_fs::FS_DIR_PREFIX;
use crate::boundaries_match::normalize_relative_posix;
use crate::graph::{GraphUncertainty, ImportKind, ModuleNode, external_package_name};
use crate::manifest::{DeclaredTask, TaskKind};
use crate::manifest_slice::transitive_prerequisites;
use crate::protocol::TaskModuleClosure;
use std::collections::{BTreeSet, HashMap};

impl CacheInputIndex<'_> {
    /// The import facts of `task` and of every prerequisite, because a prerequisite's output (a
    /// `dist/` no receipt hashes) carries whatever its own closure resolved to.
    ///
    /// `None` when there is no graph, when any closure is broken by an uncertainty, or when a
    /// project has no indexed module: an empty closure proves nothing about a non-JavaScript task.
    pub(super) fn module_closure(
        &self,
        task: &DeclaredTask,
        own: &ForwardClosure,
    ) -> Option<TaskModuleClosure> {
        let prerequisites = self.prerequisite_modules(task)?;
        self.module_closure_with(task, own, &prerequisites)
    }

    /// `module_closure` for a caller that already knows what the prerequisites can load.
    pub(super) fn module_closure_with(
        &self,
        task: &DeclaredTask,
        own: &ForwardClosure,
        prerequisites: &BTreeSet<usize>,
    ) -> Option<TaskModuleClosure> {
        let mut nodes = self.loadable_nodes(task, own)?;
        nodes.extend(prerequisites);
        Some(self.import_facts(&nodes))
    }

    /// Every module a prerequisite of `task` can load, or `None` when that cannot be proven.
    pub(super) fn prerequisite_modules(&self, task: &DeclaredTask) -> Option<BTreeSet<usize>> {
        // A manifest with no graph reader is normally planned without one, so a graph that happens
        // to be present must not make its plan, or its receipt keys, any different.
        if !self.has_graph || !self.manifest.declares_graph_reader() {
            return None;
        }
        let mut nodes = BTreeSet::new();
        for prerequisite in transitive_prerequisites(&self.tasks_by_id, task)? {
            let setup_files: &[String] = prerequisite
                .execution
                .file_narrowing
                .as_ref()
                .map_or(&[], |narrowing| narrowing.setup_files.as_slice());
            let closure = self.walk_forward_closure(&prerequisite.project, &[], setup_files)?;
            nodes.extend(self.loadable_nodes(prerequisite, &closure)?);
        }
        Some(nodes)
    }

    fn loadable_nodes(
        &self,
        task: &DeclaredTask,
        closure: &ForwardClosure,
    ) -> Option<BTreeSet<usize>> {
        let mut nodes = closure.visited_nodes.clone();
        if !nodes
            .iter()
            .any(|&index| !self.nodes[index].path.starts_with(FS_DIR_PREFIX))
        {
            return None;
        }
        if task.kind == TaskKind::Typecheck {
            // The compiler loads ambient declarations without anything importing them.
            let ambient = self
                .ambient_dts_files
                .iter()
                .filter_map(|path| self.node_by_path.get(path.as_str()).copied())
                .collect();
            let rules = WalkRules {
                blocking_paths: &self.compiler_blocking_paths,
                follows_reads: false,
            };
            let closure = self.walk_from_seeds(ambient, rules)?;
            nodes.extend(closure.visited_nodes);
        }
        Some(nodes)
    }

    fn import_facts(&self, nodes: &BTreeSet<usize>) -> TaskModuleClosure {
        let mut bare_specifiers = BTreeSet::new();
        let mut external_packages = BTreeSet::new();
        let mut dynamic_import_modules = Vec::new();
        for &index in nodes {
            let node = &self.nodes[index];
            if self
                .manifest
                .workspace
                .dynamic_import_scopes
                .contains_key(&node.path)
            {
                dynamic_import_modules.push(node.path.clone());
            }
            for import in &node.imports {
                if import.kind == ImportKind::FileRead {
                    continue;
                }
                let specifier = import
                    .specifier
                    .split_once('?')
                    .map_or(import.specifier.as_str(), |(path, _)| path);
                if !is_bare_specifier(specifier) {
                    continue;
                }
                if import.resolved_path.is_none()
                    && let Some(package) = external_package_name(specifier)
                {
                    external_packages.insert(package.to_owned());
                }
                bare_specifiers.insert(specifier.to_owned());
            }
        }
        dynamic_import_modules.sort();
        TaskModuleClosure {
            bare_specifiers: bare_specifiers.into_iter().collect(),
            external_packages: external_packages.into_iter().collect(),
            dynamic_import_modules,
        }
    }
}

/// Whether a closure-breaking uncertainty also leaves a compiler's view of the module unknown.
///
/// A compiler never runs the code it loads, so a path or specifier computed at runtime cannot
/// change what it reads. It also resolves `./x.js` to a hand-written `./x.d.ts`, which a runtime
/// resolver reports as missing.
pub(super) fn blocks_compiler(
    uncertainty: &GraphUncertainty,
    nodes: &[ModuleNode],
    node_by_path: &HashMap<&str, usize>,
) -> bool {
    match uncertainty.code.as_str() {
        "nonliteral-dynamic-import" | "nonliteral-commonjs-require" | "unresolved-fs-read" => false,
        "unresolved-local-module" => {
            let Some(&index) = node_by_path.get(uncertainty.path.as_str()) else {
                return true;
            };
            let mut unresolved = nodes[index]
                .imports
                .iter()
                .filter(|import| import.resolved_path.is_none())
                .filter(|import| {
                    import.kind != ImportKind::FileRead && import.specifier.starts_with('.')
                })
                .peekable();
            unresolved.peek().is_none()
                || unresolved.any(|import| {
                    let target = normalize_relative_posix(&uncertainty.path, &import.specifier);
                    !declaration_paths(&target)
                        .iter()
                        .any(|path| node_by_path.contains_key(path.as_str()))
                })
        }
        _ => true,
    }
}

fn declaration_paths(target: &str) -> [String; 2] {
    let stem = target.strip_suffix(".js").unwrap_or(target);
    [format!("{stem}.d.ts"), format!("{stem}/index.d.ts")]
}

fn is_bare_specifier(specifier: &str) -> bool {
    !specifier.is_empty()
        && !["./", "../", "node:", "virtual:", "\0"]
            .iter()
            .any(|prefix| specifier.starts_with(prefix))
        && specifier != "."
        && specifier != ".."
}
