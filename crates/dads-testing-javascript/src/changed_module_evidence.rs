use crate::diff_hunks::{
    ByteRange, ChangedSpot, attributed_exports_for_changed_bytes, changed_hunks,
};
use crate::erased_spans::erased_source;
use crate::facts::JsModuleFacts;
use crate::hunk_classification::{ClassifiedDiffHunks, classify_diff_hunks};
use crate::module_analysis::runtime_export_declarations_from_source;
use crate::private_helper_attribution::{
    attribute_module_hunks_with_eval, is_pure_top_level_module,
};
use crate::workspace::git_output;
use dads_testing_core::graph::ChangedModuleEvidence;
use dads_testing_core::manifest_pure_factories_from_root;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

pub(crate) fn changed_module_evidence(
    workspace_root: &Path,
    base: Option<&str>,
    modules: &[JsModuleFacts],
) -> Option<Vec<ChangedModuleEvidence>> {
    let pure_factories = manifest_pure_factories_from_root(workspace_root);
    changed_module_evidence_with_pure_factories(workspace_root, base, modules, &pure_factories)
}

pub(crate) fn changed_module_evidence_with_pure_factories(
    workspace_root: &Path,
    base: Option<&str>,
    modules: &[JsModuleFacts],
    pure_factories: &[String],
) -> Option<Vec<ChangedModuleEvidence>> {
    let comparison = git_output(
        workspace_root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            base.unwrap_or("HEAD"),
        ],
    )?;
    let comparison = std::str::from_utf8(&comparison).ok()?.trim();
    let changed_paths = git_paths(
        workspace_root,
        &[
            "diff",
            "--relative",
            "--name-only",
            "--no-renames",
            "-z",
            comparison,
            "--",
        ],
    )?;
    let untracked = git_paths(
        workspace_root,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;

    // Old paths absent from the current modules remain uncovered. Core keeps its existing
    // missing-module fallback; the inventory only avoids work for proven unchanged modules.
    let mut changes = Vec::new();
    for module in modules {
        if !changed_paths.contains(&module.path) && !untracked.contains(&module.path) {
            continue;
        }
        let Ok(source) = fs::read_to_string(workspace_root.join(&module.path)) else {
            changes.push(unattributed_evidence(&module.path));
            continue;
        };
        if untracked.contains(&module.path) {
            changes.push(untracked_module_evidence(module, &source, pure_factories));
            continue;
        }
        match tracked_module_evidence(workspace_root, comparison, module, &source, pure_factories) {
            Some(Some(change)) => changes.push(change),
            Some(None) => {}
            None => changes.push(unattributed_evidence(&module.path)),
        }
    }
    Some(changes)
}

fn git_paths(workspace_root: &Path, arguments: &[&str]) -> Option<BTreeSet<String>> {
    let output = git_output(workspace_root, arguments)?;
    if !output.is_empty() && output.last() != Some(&0) {
        return None;
    }
    output
        .split(|byte| *byte == 0)
        .filter(|path| !path.is_empty())
        .map(|path| String::from_utf8(path.to_vec()).ok())
        .collect()
}

fn load_tracked_diff_hunks(
    workspace_root: &Path,
    comparison: &str,
    path: &str,
) -> Option<Vec<crate::diff_hunks::ChangedHunk>> {
    let output = git_output(
        workspace_root,
        &[
            "--literal-pathspecs",
            "diff",
            "--unified=0",
            "--no-ext-diff",
            comparison,
            "--",
            path,
        ],
    )?;
    changed_hunks(&String::from_utf8(output).ok()?)
}

fn tracked_module_evidence(
    workspace_root: &Path,
    comparison: &str,
    module: &JsModuleFacts,
    source: &str,
    pure_factories: &[String],
) -> Option<Option<ChangedModuleEvidence>> {
    let hunks = load_tracked_diff_hunks(workspace_root, comparison, &module.path)?;
    if hunks.is_empty() {
        return Some(None);
    }
    let path = Path::new(&module.path);
    let baseline_source = load_baseline_source(workspace_root, comparison, &module.path);
    if baseline_source.is_none() && hunks.iter().any(|hunk| hunk.old.count > 0) {
        return None;
    }
    let baseline_erased = baseline_source
        .as_deref()
        .and_then(|baseline| erased_source(baseline, path));
    let current_erased = erased_source(source, path);
    let classified = classify_diff_hunks(
        &hunks,
        (baseline_source.as_deref(), baseline_erased.as_ref()),
        (source, current_erased.as_ref()),
    )?;
    if classified.all_comment_only {
        return Some(Some(plain_evidence(&module.path, false, false, None)));
    }
    let changed_type_exports = if classified.has_type_hunks {
        type_channel_exports(
            baseline_source.as_deref(),
            source,
            path,
            (&classified.non_comment_old, &classified.non_comment_new),
            pure_factories,
        )
    } else {
        Some(BTreeSet::new())
    };
    if classified.all_type_or_comment {
        return Some(Some(plain_evidence(
            &module.path,
            true,
            true,
            changed_type_exports,
        )));
    }
    // Named runtime exports would hide an unattributed type hunk from the non-runtime channel.
    let changed_type_exports = changed_type_exports?;
    Some(Some(finalize_module_evidence(
        baseline_source.as_deref(),
        source,
        module,
        &classified,
        pure_factories,
        Some(changed_type_exports),
    )))
}

/// Exports whose types an edit can reach. `None` leaves the non-runtime channel unattributed,
/// including for ambient `declare module`/`declare global` edits, which reach files that never
/// import this one.
fn type_channel_exports(
    baseline_source: Option<&str>,
    source: &str,
    path: &Path,
    spots: (&[ChangedSpot], &[ChangedSpot]),
    pure_factories: &[String],
) -> Option<BTreeSet<String>> {
    let attribution = attribute_module_hunks_with_eval(
        baseline_source,
        source,
        path,
        spots,
        pure_factories,
        true,
    )?;
    let is_ambient_edit = attribution.module_eval_changed
        && [".d.ts", ".d.mts", ".d.cts"]
            .iter()
            .any(|suffix| path.to_string_lossy().ends_with(suffix));
    (!is_ambient_edit).then_some(attribution.changed_exports)
}

/// Proved in `NamespaceAndImports.lean` (`new_pure_module_sound` / `new_impure_module_widens`):
/// pure newly-added modules attribute to their declared exports; impure ones widen. A new module
/// that emits no JavaScript at all is a type-only change.
fn untracked_module_evidence(
    module: &JsModuleFacts,
    source: &str,
    pure_factories: &[String],
) -> ChangedModuleEvidence {
    let path = Path::new(&module.path);
    if erased_source(source, path)
        .is_some_and(|erased| erased.is_typescript && erased.statements.is_empty())
    {
        let whole_file = ChangedSpot::Bytes(ByteRange {
            start: 0,
            end: source.len(),
        });
        let changed_type_exports =
            type_channel_exports(None, source, path, (&[], &[whole_file]), pure_factories);
        return plain_evidence(&module.path, true, true, changed_type_exports);
    }
    let pure = is_pure_top_level_module(source, path, pure_factories);
    let changed_exports = if pure {
        module
            .declarations
            .iter()
            .map(|decl| decl.name.clone())
            .collect()
    } else {
        BTreeSet::new()
    };
    ChangedModuleEvidence {
        path: module.path.clone(),
        changed_exports: changed_exports.clone(),
        every_hunk_is_attributed: pure,
        semantic_change: true,
        type_only_change: false,
        module_eval_changed: !pure,
        changed_type_exports: pure.then_some(changed_exports),
    }
}

fn finalize_module_evidence(
    baseline_source: Option<&str>,
    source: &str,
    module: &JsModuleFacts,
    classified: &ClassifiedDiffHunks,
    pure_factories: &[String],
    changed_type_exports: Option<BTreeSet<String>>,
) -> ChangedModuleEvidence {
    let Some(mut attr) = attribute_module_hunks_with_eval(
        baseline_source,
        source,
        Path::new(&module.path),
        (&classified.runtime_old, &classified.runtime_new),
        pure_factories,
        false,
    ) else {
        return unattributed_evidence(&module.path);
    };
    let baseline = baseline_source.unwrap_or("");
    let baseline_declarations = baseline_source
        .and_then(|baseline| {
            runtime_export_declarations_from_source(baseline, Path::new(&module.path), &module.path)
        })
        .unwrap_or_default();
    for spot in &classified.runtime_old {
        if let ChangedSpot::Bytes(range) = spot
            && let Some(exports) =
                attributed_exports_for_changed_bytes(*range, &baseline_declarations, baseline)
        {
            attr.changed_exports.extend(exports);
        }
    }
    for spot in &classified.runtime_new {
        if let ChangedSpot::Bytes(range) = spot
            && let Some(exports) =
                attributed_exports_for_changed_bytes(*range, &module.declarations, source)
        {
            attr.changed_exports.extend(exports);
        }
    }
    ChangedModuleEvidence {
        path: module.path.clone(),
        changed_exports: attr.changed_exports,
        every_hunk_is_attributed: true,
        semantic_change: true,
        type_only_change: false,
        module_eval_changed: attr.module_eval_changed || classified.erasure_changed_runtime,
        changed_type_exports,
    }
}

fn load_baseline_source(workspace_root: &Path, comparison: &str, path: &str) -> Option<String> {
    let baseline_spec = format!("{comparison}:./{path}");
    let baseline = git_output(workspace_root, &["show", &baseline_spec])?;
    String::from_utf8(baseline).ok()
}

fn unattributed_evidence(path: &str) -> ChangedModuleEvidence {
    ChangedModuleEvidence {
        path: path.to_owned(),
        changed_exports: BTreeSet::new(),
        every_hunk_is_attributed: false,
        semantic_change: true,
        type_only_change: false,
        module_eval_changed: false,
        changed_type_exports: None,
    }
}

fn plain_evidence(
    path: &str,
    semantic_change: bool,
    type_only_change: bool,
    changed_type_exports: Option<BTreeSet<String>>,
) -> ChangedModuleEvidence {
    ChangedModuleEvidence {
        path: path.to_owned(),
        changed_exports: BTreeSet::new(),
        every_hunk_is_attributed: true,
        semantic_change,
        type_only_change,
        module_eval_changed: false,
        changed_type_exports,
    }
}
