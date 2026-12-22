//! The only place the core shells out. Git answers what changed; every answer is validated as a
//! workspace-relative path before it becomes evidence.
use crate::execute::{TestingError, message};
use crate::manifest::validate_relative_path;
use std::collections::BTreeSet;
use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

/// Translates the repository-root-relative paths Git reports into workspace-relative ones.
///
/// A workspace may sit in a subdirectory of its repository (`v2/`). Paths under that prefix lose
/// it. Paths outside are dropped, or, when the workspace opts in, spelled as the parent traversal
/// that reaches them (`../v1/legacy.ts`) so they can never be mistaken for a workspace file.
pub(crate) struct RepositoryPaths {
    prefix: String,
    ignore_outside_root: bool,
}

impl RepositoryPaths {
    pub(crate) fn resolve(
        workspace_root: &Path,
        ignore_outside_root: bool,
    ) -> Result<Self, TestingError> {
        let output = git_output(workspace_root, &["rev-parse", "--show-prefix"])?;
        let prefix = std::str::from_utf8(&output)
            .map_err(|_| message("Git returned a non-UTF-8 workspace prefix."))?;
        Ok(Self {
            prefix: prefix
                .strip_suffix('\n')
                .unwrap_or(prefix)
                .replace('\\', "/"),
            ignore_outside_root,
        })
    }

    pub(crate) fn to_workspace_path(&self, repository_path: &str) -> Option<String> {
        if let Some(inside) = repository_path.strip_prefix(&self.prefix) {
            return Some(inside.to_owned());
        }
        (!self.ignore_outside_root).then(|| {
            let depth = self.prefix.matches('/').count();
            format!("{}{repository_path}", "../".repeat(depth))
        })
    }

    fn reports_outside_root(&self) -> bool {
        !self.prefix.is_empty() && !self.ignore_outside_root
    }
}

/// Runs `git diff --name-status -z` with `args`. `diff.relative` is pinned off because a user's
/// configuration could otherwise strip the prefix `RepositoryPaths` relies on.
pub(crate) fn git_changed_paths(
    workspace_root: &Path,
    repository: &RepositoryPaths,
    args: &[&str],
) -> Result<BTreeSet<String>, TestingError> {
    let mut command = vec!["-c", "diff.relative=false", "diff", "--name-status", "-z"];
    command.extend(args);
    let output = git_output(workspace_root, &command)?;
    let values: Vec<&[u8]> = output
        .split(|byte| *byte == 0)
        .filter(|value| !value.is_empty())
        .collect();
    let mut paths = BTreeSet::new();
    let mut index = 0;
    while index < values.len() {
        let status = String::from_utf8_lossy(values[index]);
        let rename_or_copy = status.starts_with('R') || status.starts_with('C');
        index += 1;
        if index >= values.len() {
            return Err(message("Git returned an incomplete name-status record."));
        }
        paths.extend(repository.to_workspace_path(&normalize_git_path(values[index])?));
        index += 1;
        if rename_or_copy {
            if index >= values.len() {
                return Err(message("Git returned an incomplete rename record."));
            }
            paths.extend(repository.to_workspace_path(&normalize_git_path(values[index])?));
            index += 1;
        }
    }
    Ok(paths)
}

pub(crate) fn git_untracked_paths(workspace_root: &Path) -> Result<BTreeSet<String>, TestingError> {
    let output = git_output(
        workspace_root,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    output
        .split(|byte| *byte == 0)
        .filter(|value| !value.is_empty())
        .map(normalize_git_path)
        .collect()
}

/// The untracked files a changed scope covers: the workspace's own, plus the rest of the repository
/// when the workspace opted into changes outside its root.
pub(crate) fn git_untracked_scope_paths(
    workspace_root: &Path,
    repository: &RepositoryPaths,
) -> Result<BTreeSet<String>, TestingError> {
    if !repository.reports_outside_root() {
        return git_untracked_paths(workspace_root);
    }
    let output = git_output(
        workspace_root,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "--full-name",
            "-z",
            ":/",
        ],
    )?;
    let mut paths = BTreeSet::new();
    for value in output.split(|byte| *byte == 0).filter(|v| !v.is_empty()) {
        paths.extend(repository.to_workspace_path(&normalize_git_path(value)?));
    }
    Ok(paths)
}

/// Reads a workspace-relative file as of `revision`. The `./` makes Git resolve the path from the
/// workspace root rather than the repository root, so a nested workspace needs no prefix here.
pub(crate) fn read_git_file(
    workspace_root: &Path,
    revision: &str,
    relative_path: &str,
) -> Option<String> {
    let output = git_output(
        workspace_root,
        &["show", &format!("{revision}:./{relative_path}")],
    )
    .ok()?;
    String::from_utf8(output).ok()
}

fn normalize_git_path(value: &[u8]) -> Result<String, TestingError> {
    let value =
        std::str::from_utf8(value).map_err(|_| message("Git returned a non-UTF-8 path."))?;
    validate_relative_path(value, "Git changed path")?;
    Ok(value.replace('\\', "/"))
}

fn git_output(workspace_root: &Path, args: &[&str]) -> Result<Vec<u8>, TestingError> {
    let output = Command::new("git")
        .args(args)
        .current_dir(workspace_root)
        .output()
        .map_err(|error| message(format!("Unable to run git: {error}")))?;
    if !output.status.success() {
        return Err(message(format!(
            "git {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    Ok(output.stdout)
}

pub(crate) fn resolve_git_ref(
    workspace_root: &Path,
    reference: &str,
) -> Result<String, TestingError> {
    let output = git_output(workspace_root, &["rev-parse", "--verify", reference])?;
    let resolved = String::from_utf8(output)
        .map_err(|_| message("Git returned a non-UTF-8 ref."))?
        .trim()
        .to_owned();
    Ok(resolved)
}

/// Returns the subset of workspace-relative `paths` that Git ignores (root and nested
/// `.gitignore`, `.git/info/exclude`, and the global excludes file), or `None` when Git cannot
/// answer (not a repository, Git missing, or a fatal error).
///
/// Tracked paths are never reported, because `git check-ignore` without `--no-index` does not
/// match index entries; callers must therefore pass file paths, not directories, so a tracked
/// file inside an ignored directory stays visible. Stdin is written from a separate thread so a
/// large batch cannot deadlock against Git filling its stdout pipe.
pub(crate) fn git_ignored_paths(
    workspace_root: &Path,
    paths: &[String],
) -> Option<BTreeSet<String>> {
    if paths.is_empty() {
        return Some(BTreeSet::new());
    }
    let mut child = Command::new("git")
        .args(["check-ignore", "--stdin", "-z"])
        .current_dir(workspace_root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let output = std::thread::scope(|scope| {
        scope.spawn(move || {
            for path in paths {
                if stdin.write_all(path.as_bytes()).is_err() || stdin.write_all(&[0]).is_err() {
                    break;
                }
            }
        });
        child.wait_with_output()
    })
    .ok()?;
    // Exit 0 = one or more paths ignored; exit 1 = none ignored; anything else = no answer.
    match output.status.code() {
        Some(0) => Some(
            output
                .stdout
                .split(|byte| *byte == 0)
                .filter(|value| !value.is_empty())
                .filter_map(|value| std::str::from_utf8(value).ok())
                .map(str::to_owned)
                .collect(),
        ),
        Some(1) => Some(BTreeSet::new()),
        _ => None,
    }
}
