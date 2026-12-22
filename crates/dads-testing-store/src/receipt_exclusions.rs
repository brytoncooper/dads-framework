//! Leaving files out of a receipt key that the module graph proves an invocation does not load.
//!
//! The graph follows imports and static reads. A configuration file, a command, a mock, or a
//! spawned process can load a file by naming it some other way, so an exclusion holds only while
//! nothing that stays hashed names an excluded file. When something might, every file is hashed.

use crate::receipt_breakdown::task_references;
use crate::receipt_cache::RunMemoCache;
use crate::receipt_inputs::{CollectedReceiptInputs, collect_receipt_input_files};
use crate::receipt_references::{
    TaskReferences, may_name_script, normalize_lexically, script_candidates, script_name,
};
use dads_testing_core::TaskReceiptRequest;
use dads_testing_core::graph::external_package_name;
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

/// The inputs left once `request.excluded_files` are taken out, or `None` when they must stay.
pub(crate) fn collect_without_excluded_files(
    request: &TaskReceiptRequest<'_>,
    memo: &RunMemoCache,
) -> Option<(CollectedReceiptInputs, TaskReferences)> {
    if request.excluded_files.is_empty() {
        return None;
    }
    let inputs = collect_receipt_input_files(request, request.excluded_files, memo)?;
    let references = task_references(request, &inputs, memo)?;
    let excluded = ExcludedFiles::new(request);
    let may_load_excluded = excluded.are_named_by_configuration(&references)
        || excluded.are_named_by_sources(&inputs, memo)
        || loads_through_unproven_name(request, &inputs, memo)?;
    (!may_load_excluded).then_some((inputs, references))
}

struct ExcludedFiles<'a> {
    root: &'a Path,
    paths: HashSet<PathBuf>,
    names: HashSet<&'a str>,
}

impl<'a> ExcludedFiles<'a> {
    fn new(request: &TaskReceiptRequest<'a>) -> Self {
        let root = request.workspace_root;
        Self {
            root,
            paths: request
                .excluded_files
                .iter()
                .map(|path| root.join(path))
                .collect(),
            names: request
                .excluded_files
                .iter()
                .filter_map(|path| path.rsplit('/').next())
                .collect(),
        }
    }

    fn are_named_by_configuration(&self, references: &TaskReferences) -> bool {
        references
            .followed_scripts
            .iter()
            .any(|script| self.paths.contains(script))
            || references
                .script_names
                .iter()
                .any(|name| self.names.contains(name.as_str()))
    }

    fn are_named_by_sources(&self, inputs: &CollectedReceiptInputs, memo: &RunMemoCache) -> bool {
        inputs.declared_files().any(|path| {
            let path = self.root.join(path);
            let Some(references) = memo.embedded_references(&path) else {
                return false;
            };
            let directory = path.parent().unwrap_or(self.root);
            let is_named = |word: &String| {
                may_name_script(word)
                    && [directory, self.root]
                        .into_iter()
                        .filter_map(|base| normalize_lexically(&base.join(word)))
                        .flat_map(|target| script_candidates(&target))
                        .any(|candidate| self.paths.contains(&candidate))
            };
            references.specifiers.iter().any(is_named)
                || references.words.iter().any(|word| {
                    is_named(word)
                        || script_name(word).is_some_and(|name| self.names.contains(name))
                })
        })
    }
}

/// Whether a hashed source passes a loading or mocking call a name the graph never resolved and
/// that may lead back into the workspace: a tsconfig alias, a subpath import, or a linked package.
fn loads_through_unproven_name(
    request: &TaskReceiptRequest<'_>,
    inputs: &CollectedReceiptInputs,
    memo: &RunMemoCache,
) -> Option<bool> {
    let proven: BTreeSet<&str> = request
        .module_closure?
        .bare_specifiers
        .iter()
        .map(String::as_str)
        .collect();
    let mut unproven = BTreeSet::new();
    for path in inputs.declared_files() {
        let path = request.workspace_root.join(path);
        let Some(references) = memo.embedded_references(&path) else {
            continue;
        };
        let names = references.specifiers.iter();
        unproven.extend(
            names
                .filter(|name| !name.starts_with('.') && !proven.contains(name.as_str()))
                .cloned(),
        );
    }
    if unproven.is_empty() {
        return Some(false);
    }
    for path in &inputs.tsconfig_files {
        let document = memo.tsconfig(&request.workspace_root.join(path))?;
        if !document.matched_paths(&unproven).is_empty() {
            return Some(true);
        }
    }
    Some(unproven.iter().any(|name| {
        name.starts_with('#')
            || external_package_name(name).is_some_and(|package| is_linked(request, package))
    }))
}

fn is_linked(request: &TaskReceiptRequest<'_>, package: &str) -> bool {
    request
        .project_roots
        .iter()
        .map(String::as_str)
        .chain(["."])
        .any(|root| {
            let installed = request.workspace_root.join(root).join("node_modules");
            fs::symlink_metadata(installed.join(package))
                .is_ok_and(|metadata| metadata.file_type().is_symlink())
        })
}
