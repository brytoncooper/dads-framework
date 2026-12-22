//! Everything one task can name: the packages and aliases its module closure imports, plus what
//! its commands, configuration files, and the scripts those run mention.

use crate::receipt_cache::RunMemoCache;
use crate::receipt_inputs::CollectedReceiptInputs;
use crate::receipt_words::{is_script_path, words_of};
use dads_testing_core::{TaskManifestSlice, TaskModuleClosure, TaskReceiptRequest};
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};

/// Following scripts past this many files says nothing useful about one task, so it stops and the
/// key binds to whole files instead.
const MAX_FOLLOWED_SCRIPTS: usize = 256;

/// Programs that run a `package.json` script by name, hiding the real command.
const SCRIPT_RUNNERS: &[&str] = &[
    "npm", "pnpm", "yarn", "bun", "nx", "turbo", "lerna", "--run",
];

/// Words that mean a command consults the manifest itself, and so depends on projects, tags, and
/// boundaries that are not in its slice.
const MANIFEST_READERS: &[&str] = &["dad", "dad-test", "dad-test-nx", "check-boundaries"];
const MANIFEST_FILE_NAME: &str = "dads.testing.json";

const SCRIPT_RESOLUTION_SUFFIXES: &[&str] = &[
    "",
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".mjs",
    ".cjs",
    "/index.ts",
    "/index.js",
];

pub(crate) struct TaskReferences {
    /// Words that may name an npm package or one of its binaries.
    pub(crate) package_words: BTreeSet<String>,
    /// Specifiers that may be resolved through a tsconfig path alias.
    pub(crate) specifiers: BTreeSet<String>,
    /// Workspace scripts that commands and configuration files lead to.
    pub(crate) followed_scripts: BTreeSet<PathBuf>,
    /// The file name of every script those mention, for paths they assemble from parts.
    pub(crate) script_names: BTreeSet<String>,
}

impl TaskReferences {
    pub(crate) fn reads_whole_manifest(&self) -> bool {
        self.package_words.iter().any(|word| {
            MANIFEST_READERS.contains(&word.as_str())
                || word.ends_with("node_modules/.bin/dad-test")
                || word.rsplit('/').next() == Some(MANIFEST_FILE_NAME)
        })
    }
}

/// `None` when a named file cannot be read or the scripts a task runs cannot be bounded.
pub(crate) fn collect_task_references(
    request: &TaskReceiptRequest<'_>,
    slice: &TaskManifestSlice,
    closure: Option<&TaskModuleClosure>,
    inputs: &CollectedReceiptInputs,
    memo: &RunMemoCache,
) -> Option<TaskReferences> {
    let mut collector = ReferenceCollector {
        root: request.workspace_root,
        memo,
        found: TaskReferences {
            package_words: BTreeSet::new(),
            specifiers: BTreeSet::new(),
            followed_scripts: BTreeSet::new(),
            script_names: BTreeSet::new(),
        },
        followed: BTreeSet::new(),
    };
    if let Some(closure) = closure {
        collector
            .found
            .package_words
            .extend(closure.external_packages.iter().cloned());
        collector
            .found
            .specifiers
            .extend(closure.bare_specifiers.iter().cloned());
    }
    collector.add_hashed_sources(inputs);
    let uses_script_runner = collector.add_commands(slice)?;
    collector.add_configs(inputs, uses_script_runner)?;
    collector.found.followed_scripts = collector.followed;
    Some(collector.found)
}

struct ReferenceCollector<'a> {
    root: &'a Path,
    memo: &'a RunMemoCache,
    found: TaskReferences,
    followed: BTreeSet<PathBuf>,
}

impl ReferenceCollector<'_> {
    fn add_hashed_sources(&mut self, inputs: &CollectedReceiptInputs) {
        for rel in inputs.declared_files() {
            let Some(references) = self.memo.embedded_references(&self.root.join(rel)) else {
                continue;
            };
            let named = &references.specifiers;
            self.found.specifiers.extend(named.iter().cloned());
            self.found.package_words.extend(named.iter().cloned());
            self.found
                .package_words
                .extend(references.words.iter().cloned());
            if rel.ends_with(".tsx") || rel.ends_with(".jsx") {
                // The automatic JSX runtime is imported by the compiler, not by the source.
                self.found.package_words.insert("react".to_owned());
            }
        }
    }

    /// Reports whether any command runs scripts by name.
    fn add_commands(&mut self, slice: &TaskManifestSlice) -> Option<bool> {
        let mut uses_script_runner = false;
        let node_options = std::env::var("NODE_OPTIONS").unwrap_or_default();
        self.found.package_words.extend(words_of(&node_options));
        for command in &slice.commands {
            let words: BTreeSet<String> = command
                .words
                .iter()
                .flat_map(|word| words_of(word))
                .collect();
            uses_script_runner |= words
                .iter()
                .any(|word| SCRIPT_RUNNERS.contains(&word.as_str()));
            let cwd = self.root.join(command.cwd.as_deref().unwrap_or("."));
            self.add_script_words(&words, &cwd, false)?;
        }
        Some(uses_script_runner)
    }

    fn add_configs(
        &mut self,
        inputs: &CollectedReceiptInputs,
        uses_script_runner: bool,
    ) -> Option<()> {
        for rel in &inputs.config_files {
            let path = self.root.join(rel);
            let directory = path.parent().unwrap_or(self.root);
            if rel.rsplit('/').next() == Some("package.json") {
                let manifest = self.memo.package_manifest_words(&path)?;
                self.found
                    .package_words
                    .extend(manifest.settings.iter().cloned());
                if uses_script_runner {
                    self.add_script_words(&manifest.scripts, directory, false)?;
                }
            } else {
                let words = self.memo.words(&path)?;
                self.add_script_words(&words, directory, is_script_path(&path))?;
            }
        }
        Some(())
    }

    /// Records `words`, then the words of every workspace script they lead to. Only code can
    /// import through an alias, so only its words count as specifiers.
    fn add_script_words(
        &mut self,
        words: &BTreeSet<String>,
        directory: &Path,
        is_code: bool,
    ) -> Option<()> {
        self.record(words, is_code);
        let mut pending = self.unvisited_scripts(words, directory);
        while let Some(script) = pending.pop() {
            if self.followed.len() > MAX_FOLLOWED_SCRIPTS {
                return None;
            }
            let words = self.memo.words(&script)?;
            self.record(&words, true);
            let directory = script.parent().unwrap_or(self.root).to_path_buf();
            pending.extend(self.unvisited_scripts(&words, &directory));
        }
        Some(())
    }

    fn record(&mut self, words: &BTreeSet<String>, is_code: bool) {
        let names = words.iter().filter_map(|word| script_name(word));
        self.found.script_names.extend(names.map(str::to_owned));
        self.found.package_words.extend(words.iter().cloned());
        if is_code {
            self.found.specifiers.extend(words.iter().cloned());
        }
    }

    fn unvisited_scripts(&mut self, words: &BTreeSet<String>, directory: &Path) -> Vec<PathBuf> {
        let mut scripts = Vec::new();
        for word in words {
            if !may_name_script(word) {
                continue;
            }
            for base in [directory, self.root] {
                let Some(script) = self.resolve_script(&base.join(word)) else {
                    continue;
                };
                if self.followed.insert(script.clone()) {
                    scripts.push(script);
                }
            }
        }
        scripts
    }

    fn resolve_script(&self, target: &Path) -> Option<PathBuf> {
        let target = normalize_lexically(target)?;
        if !target.starts_with(self.root) {
            return None;
        }
        script_candidates(&target)
            .into_iter()
            .find(|candidate| is_followable(candidate) && candidate.is_file())
    }
}

/// Every file `target` can mean when written as a script path or an import.
pub(crate) fn script_candidates(target: &Path) -> Vec<PathBuf> {
    let Some(written) = target.to_str() else {
        return Vec::new();
    };
    // TypeScript sources are imported by the `.js` name they compile to.
    let source = written
        .strip_suffix(".js")
        .or_else(|| written.strip_suffix(".mjs"));
    SCRIPT_RESOLUTION_SUFFIXES
        .iter()
        .map(|suffix| PathBuf::from(format!("{written}{suffix}")))
        .chain(
            source
                .into_iter()
                .flat_map(|stem| [format!("{stem}.ts"), format!("{stem}.mts")])
                .map(PathBuf::from),
        )
        .collect()
}

/// Whether `word` is written like the path of a workspace script.
pub(crate) fn may_name_script(word: &str) -> bool {
    let is_relative = word.starts_with("./") || word.starts_with("../");
    !word.contains("node_modules/") && (is_relative || is_followable(Path::new(word)))
}

/// The file name `word` spells out, which a path assembled from parts still has to do.
pub(crate) fn script_name(word: &str) -> Option<&str> {
    (is_followable(Path::new(word)) && !word.contains("node_modules/"))
        .then(|| word.rsplit('/').next())
        .flatten()
}

fn is_followable(path: &Path) -> bool {
    is_script_path(path)
        || path
            .extension()
            .is_some_and(|extension| extension == "sh" || extension == "bash")
}

pub(crate) fn normalize_lexically(path: &Path) -> Option<PathBuf> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            other => normalized.push(other),
        }
    }
    Some(normalized)
}
