//! Per-run ephemeral memoization for receipt key hashing.
//!
//! Cleared at the start of every scheduled run (`begin_run`), so multiple tasks in the same run
//! share one `git ls-files` scan, one manifest read, one parse per tsconfig and lockfile, and one
//! SHA-256 digest per unique input file while preserving exact fail-closed symlink and unreadable-file checks.

use crate::receipt_digest::sha256_hex;
use crate::receipt_words::{EmbeddedReferences, PackageManifestWords, is_script_path, words_of};
use dads_testing_core::{LockfileIndex, TsconfigDocument};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock, RwLock};

/// Result of querying `git ls-files` for one workspace root during a single run.
#[derive(Clone)]
pub(crate) enum GitFileInventory {
    /// Git succeeded and produced all valid UTF-8 tracked/untracked workspace-relative paths.
    Files(Arc<Vec<String>>),
    /// Git is unavailable or failed; caller may fall back to walking project roots directly.
    Unavailable,
    /// Git returned non-UTF-8 paths; caller must fail closed (skip caching).
    InvalidEncoding,
}

#[derive(Clone, Copy)]
pub(crate) enum FileDigestEntry {
    Regular([u8; 32], bool),
    Missing,
    NonRegularOrUnreadable,
}

/// Values computed at most once per path per run. Concurrent readers of one path wait for the
/// first instead of repeating its work.
struct PathMemo<T>(RwLock<HashMap<PathBuf, Arc<OnceLock<T>>>>);

impl<T> Default for PathMemo<T> {
    fn default() -> Self {
        Self(RwLock::default())
    }
}

impl<T: Clone> PathMemo<T> {
    fn get_or_compute(&self, path: &Path, compute: impl FnOnce() -> T) -> T {
        if let Ok(guard) = self.0.read()
            && let Some(cell) = guard.get(path)
        {
            let cell = Arc::clone(cell);
            drop(guard);
            return cell.get_or_init(compute).clone();
        }
        let Ok(mut guard) = self.0.write() else {
            return compute();
        };
        let cell = Arc::clone(guard.entry(path.to_path_buf()).or_default());
        drop(guard);
        cell.get_or_init(compute).clone()
    }

    fn clear(&self) {
        if let Ok(mut guard) = self.0.write() {
            guard.clear();
        }
    }
}

/// A parsed lockfile beside the digest of each entry, so tasks that share packages never rehash
/// them.
pub(crate) struct DigestedLockfile {
    pub(crate) index: LockfileIndex,
    pub(crate) digests: HashMap<String, String>,
}

#[derive(Default)]
pub(crate) struct RunMemoCache {
    manifest_bytes: PathMemo<Option<Arc<Vec<u8>>>>,
    git_inventories: PathMemo<GitFileInventory>,
    files: PathMemo<InspectedFile>,
    words: PathMemo<Option<Arc<BTreeSet<String>>>>,
    package_manifests: PathMemo<Option<Arc<PackageManifestWords>>>,
    tsconfigs: PathMemo<Option<Arc<TsconfigDocument>>>,
    lockfiles: PathMemo<Option<Arc<DigestedLockfile>>>,
}

impl RunMemoCache {
    pub(crate) fn clear(&self) {
        self.manifest_bytes.clear();
        self.git_inventories.clear();
        self.files.clear();
        self.words.clear();
        self.package_manifests.clear();
        self.tsconfigs.clear();
        self.lockfiles.clear();
    }

    pub(crate) fn manifest_bytes(&self, manifest_path: &Path) -> Option<Arc<Vec<u8>>> {
        self.manifest_bytes
            .get_or_compute(manifest_path, || fs::read(manifest_path).ok().map(Arc::new))
    }

    pub(crate) fn git_inventory(&self, workspace_root: &Path) -> GitFileInventory {
        self.git_inventories
            .get_or_compute(workspace_root, || scan_git_files(workspace_root))
    }

    /// Inspects and hashes a file once per run, distinguishing missing files (e.g. deleted tracked
    /// paths) from symlinks or unreadable files (which must fail closed).
    pub(crate) fn file_entry(&self, path: &Path) -> FileDigestEntry {
        self.inspected(path).entry
    }

    /// What a source file names outside its import declarations, read in the same pass that
    /// hashes it. `None` for a file that is not JavaScript or TypeScript.
    pub(crate) fn embedded_references(&self, path: &Path) -> Option<Arc<EmbeddedReferences>> {
        self.inspected(path).references
    }

    fn inspected(&self, path: &Path) -> InspectedFile {
        self.files
            .get_or_compute(path, || inspect_and_hash_file(path))
    }

    /// Every word of a text file, or `None` when it cannot be read.
    pub(crate) fn words(&self, path: &Path) -> Option<Arc<BTreeSet<String>>> {
        self.words.get_or_compute(path, || {
            let bytes = fs::read(path).ok()?;
            Some(Arc::new(words_of(&String::from_utf8_lossy(&bytes))))
        })
    }

    pub(crate) fn package_manifest_words(&self, path: &Path) -> Option<Arc<PackageManifestWords>> {
        self.package_manifests.get_or_compute(path, || {
            PackageManifestWords::parse(&fs::read_to_string(path).ok()?).map(Arc::new)
        })
    }

    pub(crate) fn tsconfig(&self, path: &Path) -> Option<Arc<TsconfigDocument>> {
        self.tsconfigs.get_or_compute(path, || {
            TsconfigDocument::parse(&fs::read_to_string(path).ok()?).map(Arc::new)
        })
    }

    pub(crate) fn lockfile(&self, path: &Path) -> Option<Arc<DigestedLockfile>> {
        self.lockfiles.get_or_compute(path, || {
            let index = LockfileIndex::parse(&fs::read_to_string(path).ok()?)?;
            let digests = index
                .entries()
                .map(|(key, entry)| (key.to_owned(), sha256_hex(entry.canonical.as_bytes())))
                .collect();
            Some(Arc::new(DigestedLockfile { index, digests }))
        })
    }
}

#[derive(Clone)]
struct InspectedFile {
    entry: FileDigestEntry,
    references: Option<Arc<EmbeddedReferences>>,
}

impl InspectedFile {
    fn unhashed(entry: FileDigestEntry) -> Self {
        Self {
            entry,
            references: None,
        }
    }
}

fn scan_git_files(workspace_root: &Path) -> GitFileInventory {
    let output = Command::new("git")
        .args([
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
        ])
        .current_dir(workspace_root)
        .output()
        .ok();
    let Some(output) = output.filter(|out| out.status.success()) else {
        return GitFileInventory::Unavailable;
    };
    let mut files = Vec::new();
    for raw in output.stdout.split(|byte| *byte == 0) {
        if raw.is_empty() {
            continue;
        }
        let Ok(rel) = std::str::from_utf8(raw) else {
            return GitFileInventory::InvalidEncoding;
        };
        files.push(rel.to_owned());
    }
    GitFileInventory::Files(Arc::new(files))
}

fn inspect_and_hash_file(path: &Path) -> InspectedFile {
    let metadata = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return InspectedFile::unhashed(FileDigestEntry::Missing);
        }
        Err(_) => return InspectedFile::unhashed(FileDigestEntry::NonRegularOrUnreadable),
    };
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return InspectedFile::unhashed(FileDigestEntry::NonRegularOrUnreadable);
    }
    let Ok(bytes) = fs::read(path) else {
        return InspectedFile::unhashed(FileDigestEntry::NonRegularOrUnreadable);
    };
    InspectedFile {
        entry: FileDigestEntry::Regular(Sha256::digest(&bytes).into(), is_executable(&metadata)),
        references: is_script_path(path)
            .then(|| Arc::new(EmbeddedReferences::scan(&String::from_utf8_lossy(&bytes)))),
    }
}

#[cfg(unix)]
fn is_executable(metadata: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode() & 0o111 != 0
}

#[cfg(not(unix))]
fn is_executable(_metadata: &fs::Metadata) -> bool {
    false
}
