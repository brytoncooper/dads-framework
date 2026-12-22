//! Assembling the named components one receipt key is hashed from.
//!
//! The manifest, the tsconfigs, and the npm lockfile are workspace-wide files of which one task
//! can reach only a part. Each binds in part when that part is proven, and whole otherwise.

use crate::receipt_cache::{FileDigestEntry, RunMemoCache};
use crate::receipt_digest::{ComponentBuilder, hex, sha256_hex};
use crate::receipt_exclusions::collect_without_excluded_files;
use crate::receipt_inputs::{CollectedReceiptInputs, collect_receipt_input_files};
use crate::receipt_policy::NPM_LOCKFILE;
use crate::receipt_references::{TaskReferences, collect_task_references};
use crate::receipt_words::words_of;
use dads_testing_core::{
    ManifestIdentity, ReceiptKeyBreakdown, ReceiptKeyComponent, TaskReceiptRequest,
};
use std::collections::BTreeSet;
use std::process::Command;
use std::sync::OnceLock;

const AMBIENT_RUNTIME_ENV_KEYS: &[&str] = &["TZ", "NODE_ENV", "NODE_OPTIONS", "LC_ALL", "LANG"];

/// `None` when any input is a symlink, unreadable, or outside the workspace.
pub(crate) fn build_breakdown(
    request: &TaskReceiptRequest<'_>,
    memo: &RunMemoCache,
) -> Option<ReceiptKeyBreakdown> {
    let (inputs, references) = match collect_without_excluded_files(request, memo) {
        Some((inputs, references)) => (inputs, Some(references)),
        None => {
            let inputs = collect_receipt_input_files(request, &[], memo)?;
            let references = task_references(request, &inputs, memo);
            (inputs, references)
        }
    };
    // Only a proven closure says which imports there are, so only then can a file bind in part. A
    // module with a declared dynamic scope names its target at runtime, perhaps by an alias.
    let has_enumerated_imports = request
        .module_closure
        .is_some_and(|closure| closure.dynamic_import_modules.is_empty());
    let mut reachable = references
        .as_ref()
        .filter(|_| has_enumerated_imports)
        .map(|references| Reachable {
            specifiers: &references.specifiers,
            package_words: references.package_words.clone(),
        });
    let components = ComponentSource {
        request,
        inputs: &inputs,
        memo,
    };
    let (tsconfig_options, tsconfig_paths) = components.tsconfigs(reachable.as_mut())?;
    Some(ReceiptKeyBreakdown {
        runtime: runtime_component(),
        task_command: task_command_component(request),
        env: env_component(request),
        manifest_slice: components.manifest(references.as_ref())?,
        tsconfig_options,
        tsconfig_paths,
        lockfile_packages: components.lockfiles(reachable.as_ref())?,
        source_files: components.files(&inputs.source_files)?,
        impact_files: components.impact_files()?,
        extra_files: components.extra_files()?,
        selected_files: selected_files_component(request),
    })
}

pub(crate) fn task_references(
    request: &TaskReceiptRequest<'_>,
    inputs: &CollectedReceiptInputs,
    memo: &RunMemoCache,
) -> Option<TaskReferences> {
    request.manifest_slice.and_then(|slice| {
        collect_task_references(request, slice, request.module_closure, inputs, memo)
    })
}

/// What a task with a proven closure can reach through its tsconfigs and lockfile.
struct Reachable<'a> {
    specifiers: &'a BTreeSet<String>,
    package_words: BTreeSet<String>,
}

struct ComponentSource<'a> {
    request: &'a TaskReceiptRequest<'a>,
    inputs: &'a CollectedReceiptInputs,
    memo: &'a RunMemoCache,
}

impl ComponentSource<'_> {
    fn manifest(&self, references: Option<&TaskReferences>) -> Option<ReceiptKeyComponent> {
        let mut component = ComponentBuilder::default();
        if let Some(slice) = self.request.manifest_slice {
            for (name, value) in &slice.fields {
                component.push_text(name, value);
            }
        }
        if references.is_none_or(TaskReferences::reads_whole_manifest) {
            let digest = match self.request.manifest {
                ManifestIdentity::File(path) => sha256_hex(&self.memo.manifest_bytes(path)?),
                ManifestIdentity::Inline(bytes) => sha256_hex(bytes),
            };
            component.push_digest("(whole manifest)", digest, None);
        }
        Some(component.finish())
    }

    /// The options and alias components. A tsconfig hashed among the declared files needs neither,
    /// but its options still name packages.
    fn tsconfigs(
        &self,
        reachable: Option<&mut Reachable<'_>>,
    ) -> Option<(ReceiptKeyComponent, ReceiptKeyComponent)> {
        let mut options = ComponentBuilder::default();
        let mut paths = ComponentBuilder::default();
        let undeclared = self
            .inputs
            .tsconfig_files
            .iter()
            .filter(|path| !self.inputs.is_declared(path));
        let documents: Option<Vec<_>> = self
            .inputs
            .tsconfig_files
            .iter()
            .map(|path| {
                let document = self
                    .memo
                    .tsconfig(&self.request.workspace_root.join(path))?;
                Some((path, document))
            })
            .collect();
        let (Some(reachable), Some(documents)) = (reachable, documents) else {
            self.push_files(undeclared, &mut options)?;
            return Some((options.finish(), paths.finish()));
        };
        for (path, document) in documents {
            let is_declared = self.inputs.is_declared(path);
            if !is_declared {
                options.push_text(path, "present");
            }
            for (name, value) in document.options() {
                reachable.package_words.extend(words_of(value));
                if !is_declared {
                    options.push_text(format!("{path}#{name}"), value);
                }
            }
            for (pattern, targets) in document.matched_paths(reachable.specifiers) {
                reachable.package_words.extend(words_of(targets));
                if !is_declared {
                    paths.push_text(format!("{path}#{pattern}"), targets);
                }
            }
        }
        Some((options.finish(), paths.finish()))
    }

    fn lockfiles(&self, reachable: Option<&Reachable<'_>>) -> Option<ReceiptKeyComponent> {
        let mut component = ComponentBuilder::default();
        for path in &self.inputs.lockfiles {
            if self.inputs.is_declared(path) {
                continue;
            }
            let is_bound_in_part = path == NPM_LOCKFILE
                && reachable.is_some_and(|reachable| {
                    self.push_reachable_packages(path, reachable, &mut component)
                        .is_some()
                });
            if !is_bound_in_part {
                self.push_files(std::iter::once(path), &mut component)?;
            }
        }
        Some(component.finish())
    }

    /// Adds nothing and returns `None` when the lockfile cannot be bound in part.
    fn push_reachable_packages(
        &self,
        path: &str,
        reachable: &Reachable<'_>,
        component: &mut ComponentBuilder,
    ) -> Option<()> {
        let lockfile = self
            .memo
            .lockfile(&self.request.workspace_root.join(path))?;
        let keys = lockfile
            .index
            .reachable_keys(reachable.package_words.iter().map(String::as_str))?;
        component.push_text(
            "lockfileVersion",
            &lockfile.index.lockfile_version().to_string(),
        );
        for key in keys {
            // Both maps were built from the same entries, so a reachable key has a digest.
            let digest = lockfile.digests.get(key).cloned().unwrap_or_default();
            let version = lockfile
                .index
                .entry(key)
                .and_then(|entry| entry.version.clone());
            component.push_digest(key, digest, version);
        }
        Some(())
    }

    fn files(&self, paths: &BTreeSet<String>) -> Option<ReceiptKeyComponent> {
        let mut component = ComponentBuilder::default();
        self.push_files(paths.iter(), &mut component)?;
        Some(component.finish())
    }

    fn impact_files(&self) -> Option<ReceiptKeyComponent> {
        let mut component = ComponentBuilder::default();
        for pattern in self.request.impact_paths {
            component.push_text(format!("(impact path) {pattern}"), pattern);
        }
        self.push_files(self.inputs.impact_files.iter(), &mut component)?;
        Some(component.finish())
    }

    /// Setup files and closure modules outside every project root, then tool configuration.
    fn extra_files(&self) -> Option<ReceiptKeyComponent> {
        let mut component = ComponentBuilder::default();
        for missing in &self.inputs.missing_extra_files {
            component.push_text(missing, "missing");
        }
        self.push_files(self.inputs.extra_files.iter(), &mut component)?;
        let undeclared_configs = self
            .inputs
            .config_files
            .iter()
            .filter(|path| !self.inputs.is_declared(path));
        self.push_files(undeclared_configs, &mut component)?;
        Some(component.finish())
    }

    fn push_files<'p>(
        &self,
        paths: impl Iterator<Item = &'p String>,
        component: &mut ComponentBuilder,
    ) -> Option<()> {
        for path in paths {
            let full = self.request.workspace_root.join(path);
            let FileDigestEntry::Regular(digest, executable) = self.memo.file_entry(&full) else {
                return None;
            };
            component.push_digest(
                path,
                hex(digest),
                executable.then(|| "executable".to_owned()),
            );
        }
        Some(())
    }
}

fn runtime_component() -> ReceiptKeyComponent {
    let mut component = ComponentBuilder::default();
    component.push_text("fingerprint", &runtime_fingerprint());
    component.finish()
}

fn task_command_component(request: &TaskReceiptRequest<'_>) -> ReceiptKeyComponent {
    let mut component = ComponentBuilder::default();
    component.push_text("task", request.task_id);
    component.push_text("project", request.project);
    component.push_text("executable", request.executable);
    for (index, arg) in request.args.iter().enumerate() {
        component.push_text(format!("args[{index}]"), arg);
    }
    component.push_text("cwd", request.cwd.unwrap_or_default());
    component.push_text("shell", if request.shell { "true" } else { "false" });
    component.finish()
}

fn env_component(request: &TaskReceiptRequest<'_>) -> ReceiptKeyComponent {
    let mut component = ComponentBuilder::default();
    for (key, value) in request.env {
        component.push_text(key, value);
    }
    for key in AMBIENT_RUNTIME_ENV_KEYS {
        if !request.env.contains_key(*key) {
            let value = std::env::var(key).unwrap_or_default();
            component.push_text(format!("(ambient) {key}"), &value);
        }
    }
    component.finish()
}

fn selected_files_component(request: &TaskReceiptRequest<'_>) -> ReceiptKeyComponent {
    let mut component = ComponentBuilder::default();
    for file in request.selected_files {
        component.push_text(file, "selected");
    }
    component.finish()
}

fn runtime_fingerprint() -> String {
    if let Ok(explicit) = std::env::var("DADS_TESTING_RUNTIME_FINGERPRINT")
        && !explicit.trim().is_empty()
    {
        return explicit;
    }
    static DETECTED: OnceLock<String> = OnceLock::new();
    DETECTED
        .get_or_init(|| {
            let node = Command::new("node")
                .arg("--version")
                .output()
                .ok()
                .filter(|out| out.status.success())
                .and_then(|out| String::from_utf8(out.stdout).ok())
                .map(|v| v.trim().to_owned())
                .unwrap_or_default();
            format!("{}-{}-{node}", std::env::consts::OS, std::env::consts::ARCH)
        })
        .clone()
}
