//! One commit checked out into a throwaway directory, so a receipt key can be computed for it by
//! the same code that computes the working tree's.
//!
//! The snapshot is its own repository that borrows the source repository's object store. The source
//! repository's index, worktree list, refs, configuration, and hooks are never touched.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static SNAPSHOT_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Settings that change the bytes Git writes to disk.
const CHECKOUT_SETTINGS: &[&str] = &["core.autocrlf", "core.eol", "core.symlinks"];

/// Set when a hook or another Git command started this process; each would redirect a command
/// meant for the snapshot at the source repository.
const REPOSITORY_ENVIRONMENT: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

/// Deleted from disk when dropped.
pub struct CommitSnapshot {
    directory: PathBuf,
    workspace_root: PathBuf,
    commit: String,
}

impl CommitSnapshot {
    pub fn check_out(workspace_root: &Path, reference: &str) -> Result<Self, String> {
        let commit = git(
            workspace_root,
            &[
                "rev-parse",
                "--verify",
                "--end-of-options",
                &format!("{reference}^{{commit}}"),
            ],
        )
        .map_err(|error| format!("Cannot resolve {reference} to a commit: {error}"))?;
        let directory = create_private_directory()?;
        // Built first so that every failure below still deletes the directory.
        let mut snapshot = Self {
            workspace_root: directory.clone(),
            directory,
            commit,
        };
        snapshot
            .populate(workspace_root)
            .map_err(|error| format!("Cannot check out {reference}: {error}"))?;
        Ok(snapshot)
    }

    /// The directory that corresponds to the workspace root the snapshot was taken from.
    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    pub fn commit(&self) -> &str {
        &self.commit
    }

    fn populate(&mut self, source: &Path) -> Result<(), String> {
        let objects = git(
            source,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                "objects",
            ],
        )?;
        let object_format = git(source, &["rev-parse", "--show-object-format"])?;
        let prefix = git(source, &["rev-parse", "--show-prefix"])?;
        let directory = self.directory.clone();
        git(
            &directory,
            &[
                "init",
                "--quiet",
                "--template=",
                &format!("--object-format={object_format}"),
            ],
        )?;
        for setting in CHECKOUT_SETTINGS {
            if let Ok(value) = git(source, &["config", "--get", setting]) {
                git(&directory, &["config", setting, &value])?;
            }
        }
        let info = directory.join(".git/objects/info");
        fs::create_dir_all(&info)
            .and_then(|()| fs::write(info.join("alternates"), format!("{objects}\n")))
            .map_err(|error| error.to_string())?;
        // The planner reads the current commit of whatever workspace it is given.
        git(
            &directory,
            &["update-ref", "--no-deref", "HEAD", &self.commit],
        )?;
        git(&directory, &["read-tree", &self.commit])?;
        git(
            &directory,
            &["checkout-index", "--all", "--force", "--quiet"],
        )?;
        self.workspace_root = directory.join(prefix);
        if !self.workspace_root.is_dir() {
            return Err("the workspace directory does not exist in that commit.".to_owned());
        }
        link_installed_packages(source, &self.workspace_root)
    }
}

impl Drop for CommitSnapshot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

/// A commit has no `node_modules`, but workspace packages import each other through links in it.
/// Without them the snapshot's dependency graph would lose those edges and report a smaller
/// closure than the working tree does.
fn link_installed_packages(source: &Path, snapshot: &Path) -> Result<(), String> {
    let source = source.canonicalize().map_err(|error| error.to_string())?;
    let manifests = git(
        snapshot,
        &["ls-files", "-z", "--", "package.json", "*/package.json"],
    )?;
    for manifest in manifests.split('\0').filter(|path| !path.is_empty()) {
        let directory = manifest.rsplit_once('/').map_or("", |(parent, _)| parent);
        let installed = source.join(directory).join("node_modules");
        if installed.is_dir() {
            link_package_directory(
                &source,
                snapshot,
                &installed,
                &snapshot.join(directory).join("node_modules"),
            )
            .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn link_package_directory(
    source: &Path,
    snapshot: &Path,
    installed: &Path,
    mirrored: &Path,
) -> std::io::Result<()> {
    fs::create_dir_all(mirrored)?;
    for entry in fs::read_dir(installed)? {
        let entry = entry?;
        let name = entry.file_name();
        let mirrored_entry = mirrored.join(&name);
        let text = name.to_string_lossy();
        if text.starts_with('@') && entry.file_type()?.is_dir() {
            link_package_directory(source, snapshot, &entry.path(), &mirrored_entry)?;
            continue;
        }
        if text.starts_with('.') || mirrored_entry.symlink_metadata().is_ok() {
            continue;
        }
        let Ok(target) = entry.path().canonicalize() else {
            continue;
        };
        // A link to a workspace package has to reach the snapshot's copy of that package.
        let target = match target.strip_prefix(source) {
            Ok(inside) if !inside.iter().any(|part| part == "node_modules") => {
                snapshot.join(inside)
            }
            _ => target,
        };
        if target.is_dir() {
            link_directory(&target, &mirrored_entry)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn link_directory(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
fn link_directory(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_dir(target, link)
}

fn create_private_directory() -> Result<PathBuf, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    let sequence = SNAPSHOT_COUNTER.fetch_add(1, Ordering::Relaxed);
    let directory = std::env::temp_dir().join(format!(
        "dad-test-commit-{}-{nanos}-{sequence}",
        std::process::id()
    ));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(&directory)
        .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
    directory.canonicalize().map_err(|error| error.to_string())
}

fn git(directory: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    command
        .args(["-c", "core.hooksPath=/dev/null"])
        .args(args)
        .current_dir(directory)
        // Fetching large files for a comparison nobody will run is never worth it.
        .env("GIT_LFS_SKIP_SMUDGE", "1");
    for variable in REPOSITORY_ENVIRONMENT {
        command.env_remove(variable);
    }
    let output = command.output().map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    String::from_utf8(output.stdout)
        .map(|text| text.trim_end_matches(['\n', '\r']).to_owned())
        .map_err(|error| error.to_string())
}
