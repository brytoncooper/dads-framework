//! Collects every content-hashed workspace file contributing to a task receipt key.
//!
//! Fails closed (`None`) on any symlink, unreadable file, path traversal, or non-UTF-8 entry.

use crate::receipt_cache::{FileDigestEntry, GitFileInventory, RunMemoCache};
use crate::receipt_policy::{
    collect_policy_files, collect_project_and_ancestor_configs, collect_root_tsconfig_files,
    expand_tsconfig_extends_files,
};
use dads_testing_core::{TaskReceiptRequest, path_matches_impact};
use std::collections::BTreeSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path};

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    "coverage",
    "target",
    ".lake",
    "_apalache-out",
];

/// The workspace files behind one receipt key. Each declared file appears in exactly one of the
/// source, impact, and extra sets, and is always hashed whole.
pub(crate) struct CollectedReceiptInputs {
    /// Files inside the planner-computed project roots.
    pub(crate) source_files: BTreeSet<String>,
    /// Files outside those roots that a declared impact path matches.
    pub(crate) impact_files: BTreeSet<String>,
    /// Remaining setup files, closure modules, and direct file reads.
    pub(crate) extra_files: BTreeSet<String>,
    pub(crate) missing_extra_files: BTreeSet<String>,
    /// Tool configuration, `package.json`, and `.env*` files, wherever they live.
    pub(crate) config_files: BTreeSet<String>,
    /// Every root, ancestor, and project tsconfig, and every workspace file they extend.
    pub(crate) tsconfig_files: BTreeSet<String>,
    pub(crate) lockfiles: BTreeSet<String>,
}

impl CollectedReceiptInputs {
    /// Files something declared as an input in their own right, so no slice may stand in for them.
    pub(crate) fn declared_files(&self) -> impl Iterator<Item = &String> {
        self.source_files
            .iter()
            .chain(&self.impact_files)
            .chain(&self.extra_files)
    }

    pub(crate) fn is_declared(&self, path: &str) -> bool {
        self.source_files.contains(path)
            || self.impact_files.contains(path)
            || self.extra_files.contains(path)
    }
}

pub(crate) fn collect_receipt_input_files(
    request: &TaskReceiptRequest<'_>,
    excluded_files: &[String],
    memo: &RunMemoCache,
) -> Option<CollectedReceiptInputs> {
    let root = request.workspace_root;
    let mut config_files = BTreeSet::new();
    let mut tsconfig_files = BTreeSet::new();
    let mut lockfiles = BTreeSet::new();
    collect_policy_files(root, &mut config_files, &mut lockfiles)?;
    collect_root_tsconfig_files(root, &mut tsconfig_files)?;
    collect_project_and_ancestor_configs(
        root,
        request.project_roots,
        &mut config_files,
        &mut tsconfig_files,
    )?;
    expand_tsconfig_extends_files(root, &mut tsconfig_files)?;

    let mut extra_files = BTreeSet::new();
    let mut missing_extra_files = BTreeSet::new();
    collect_extra_input_files(request, memo, &mut extra_files, &mut missing_extra_files)?;

    for impact_path in request.impact_paths {
        if !is_safe_relative_path(impact_path) {
            return None;
        }
    }
    let mut source_files = BTreeSet::new();
    let mut impact_files = BTreeSet::new();
    if !collect_git_input_files(request, memo, &mut source_files, &mut impact_files)? {
        collect_fs_source_files(root, request.project_roots, &mut source_files)?;
    }
    for excluded in excluded_files {
        if !is_tool_config_path(excluded) {
            source_files.remove(excluded);
        }
    }
    // Every declared impact path (exact file, directory, or glob) is also walked directly on disk
    // so gitignored generated files (for example `generated/*.json`) and symlinks outside Git's
    // inventory are always hashed or fail closed.
    for pattern in request.impact_paths {
        collect_fs_impact_path(root, pattern, &mut impact_files)?;
    }

    impact_files.retain(|path| !source_files.contains(path));
    extra_files.retain(|path| !source_files.contains(path) && !impact_files.contains(path));
    missing_extra_files.retain(|path| !source_files.contains(path) && !impact_files.contains(path));
    let mut inputs = CollectedReceiptInputs {
        source_files,
        impact_files,
        extra_files,
        missing_extra_files,
        config_files,
        tsconfig_files,
        lockfiles,
    };
    let declared_configs: Vec<String> = inputs
        .declared_files()
        .filter(|path| is_tool_config_path(path))
        .cloned()
        .collect();
    inputs.config_files.extend(declared_configs);
    Some(inputs)
}

/// `vitest.config.ts`, `.eslintrc.json`, `.babelrc`: files that load plugins by name.
fn is_tool_config_path(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.contains(".config.")
        || (name.starts_with('.')
            && name
                .split('.')
                .any(|segment| segment.len() > 2 && segment.ends_with("rc")))
}

fn collect_extra_input_files(
    request: &TaskReceiptRequest<'_>,
    memo: &RunMemoCache,
    files: &mut BTreeSet<String>,
    missing_extra_files: &mut BTreeSet<String>,
) -> Option<()> {
    for raw in request.setup_files.iter().chain(request.extra_files.iter()) {
        if !is_safe_relative_path(raw) {
            return None;
        }
        let candidate = request.workspace_root.join(raw);
        match memo.file_entry(&candidate) {
            FileDigestEntry::Regular(_, _) => {
                files.insert(raw.clone());
            }
            FileDigestEntry::Missing => {
                missing_extra_files.insert(raw.clone());
            }
            FileDigestEntry::NonRegularOrUnreadable => return None,
        }
    }
    Some(())
}

/// Sorts Git's inventory into project sources and impact matches. `Some(false)` when Git cannot
/// answer and the caller has to walk the project roots itself.
fn collect_git_input_files(
    request: &TaskReceiptRequest<'_>,
    memo: &RunMemoCache,
    source_files: &mut BTreeSet<String>,
    impact_files: &mut BTreeSet<String>,
) -> Option<bool> {
    let all_files = match memo.git_inventory(request.workspace_root) {
        GitFileInventory::Files(files) => files,
        GitFileInventory::Unavailable => return Some(false),
        GitFileInventory::InvalidEncoding => return None,
    };
    for rel in all_files.iter() {
        let matched = if matches_any_project_root(rel, request.project_roots) {
            &mut *source_files
        } else if request
            .impact_paths
            .iter()
            .any(|pattern| path_matches_impact(rel, pattern))
        {
            &mut *impact_files
        } else {
            continue;
        };
        match memo.file_entry(&request.workspace_root.join(rel)) {
            FileDigestEntry::Regular(_, _) => {
                matched.insert(rel.clone());
            }
            FileDigestEntry::Missing => {}
            FileDigestEntry::NonRegularOrUnreadable => return None,
        }
    }
    Some(true)
}

fn collect_fs_source_files(
    workspace_root: &Path,
    project_roots: &[String],
    files: &mut BTreeSet<String>,
) -> Option<()> {
    for root in project_roots {
        if !is_safe_relative_path(root) {
            return None;
        }
        let trimmed = normalize_non_glob_path(root);
        let (start, prefix) = if trimmed.is_empty() || trimmed == "." {
            (workspace_root.to_path_buf(), String::new())
        } else {
            (workspace_root.join(trimmed), trimmed.to_owned())
        };
        match fs::symlink_metadata(&start) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return None;
                }
                if meta.is_file() {
                    files.insert(prefix);
                } else if meta.is_dir() {
                    walk_regular_files_matching(&start, &prefix, files, &|_| true)?;
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return None,
        }
    }
    Some(())
}

fn collect_fs_impact_path(
    workspace_root: &Path,
    pattern: &str,
    files: &mut BTreeSet<String>,
) -> Option<()> {
    if !pattern.contains('*') {
        let trimmed = normalize_non_glob_path(pattern);
        let (target, prefix) = if trimmed.is_empty() || trimmed == "." {
            (workspace_root.to_path_buf(), String::new())
        } else {
            (workspace_root.join(trimmed), trimmed.to_owned())
        };
        match fs::symlink_metadata(&target) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return None;
                }
                if meta.is_file() {
                    files.insert(prefix);
                } else if meta.is_dir() {
                    walk_regular_files_matching(&target, &prefix, files, &|_| true)?;
                } else {
                    return None;
                }
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return None,
        }
        return Some(());
    }
    let literal_prefix = glob_literal_prefix(pattern);
    let start = if literal_prefix.is_empty() {
        workspace_root.to_path_buf()
    } else {
        workspace_root.join(&literal_prefix)
    };
    match fs::symlink_metadata(&start) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return None;
            }
            if meta.is_dir() {
                walk_regular_files_matching(&start, &literal_prefix, files, &|rel| {
                    path_matches_impact(rel, pattern)
                })?;
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    Some(())
}

fn glob_literal_prefix(pattern: &str) -> String {
    let mut segments = Vec::new();
    for segment in pattern.split('/') {
        if segment.contains('*') {
            break;
        }
        if !segment.is_empty() {
            segments.push(segment);
        }
    }
    segments.join("/")
}

fn normalize_non_glob_path(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed == "." {
        "."
    } else {
        trimmed.trim_end_matches('/')
    }
}

fn is_safe_relative_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let path = Path::new(trimmed);
    !path.is_absolute()
        && !path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
}

fn matches_any_project_root(rel: &str, project_roots: &[String]) -> bool {
    project_roots.iter().any(|root| {
        let trimmed = root.trim().trim_matches('/');
        trimmed.is_empty()
            || trimmed == "."
            || rel == trimmed
            || rel
                .strip_prefix(trimmed)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

fn walk_regular_files_matching(
    dir: &Path,
    prefix: &str,
    out: &mut BTreeSet<String>,
    predicate: &impl Fn(&str) -> bool,
) -> Option<()> {
    let dir_meta = fs::symlink_metadata(dir).ok()?;
    if dir_meta.file_type().is_symlink() {
        return None;
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries {
        let entry = entry.ok()?;
        let name = entry.file_name().to_str()?.to_owned();
        if IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).ok()?;
        if meta.file_type().is_symlink() {
            return None;
        }
        let rel = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        if meta.is_dir() {
            walk_regular_files_matching(&path, &rel, out, predicate)?;
        } else if meta.is_file() && predicate(&rel) {
            out.insert(rel);
        }
    }
    Some(())
}
