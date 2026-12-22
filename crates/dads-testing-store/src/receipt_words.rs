//! Reading the package names, binaries, and scripts a text file mentions, without parsing it.
//!
//! The dependency graph records import declarations. Configuration files, commands, and a few
//! source constructs name packages in other ways, and a receipt key may leave a package out only
//! when nothing the task can reach names it. These readers therefore over-collect: a word that
//! names no installed package is ignored later, and one that does costs only a spurious miss.

use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

const SCRIPT_EXTENSIONS: &[&str] = &["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"];

/// Calls whose first argument is a module specifier but which are not import declarations.
const MODULE_CALLEES: &[&str] = &[
    "import",
    "require",
    "resolve",
    "mock",
    "doMock",
    "unmock",
    "doUnmock",
    "importActual",
    "importMock",
    "requireActual",
    "requireMock",
];

/// Comment directives followed by a package or environment name.
const NAMING_DIRECTIVES: &[&str] = &[
    "@jsxImportSource",
    "@vitest-environment",
    "@jest-environment",
    "<reference types=",
];

/// Any of these means the file can start a program or load a module by a computed name, so
/// everything it says has to be read.
const PROCESS_MARKERS: &[&str] = &[
    "child_process",
    "worker_threads",
    "createRequire",
    "execa",
    "cross-spawn",
    "from \"zx\"",
    "from 'zx'",
    "new Worker(",
];

/// Fields of a `package.json` that only restate dependencies (which the lockfile entries already
/// carry) or describe the package to a reader.
const DESCRIPTIVE_MANIFEST_FIELDS: &[&str] = &[
    "name",
    "version",
    "description",
    "keywords",
    "author",
    "contributors",
    "repository",
    "homepage",
    "bugs",
    "license",
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "peerDependenciesMeta",
    "optionalDependencies",
    "bundleDependencies",
    "bundledDependencies",
    "overrides",
    "resolutions",
];

pub(crate) fn is_script_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| SCRIPT_EXTENSIONS.contains(&extension))
}

pub(crate) fn words_of(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || "@/._-+".contains(c)))
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// What one source file names outside its import declarations.
#[derive(Debug, Default)]
pub(crate) struct EmbeddedReferences {
    /// Module specifiers passed to a loading or mocking call, or named by a directive.
    pub(crate) specifiers: BTreeSet<String>,
    /// Every word of a file that can start programs, and otherwise nothing.
    pub(crate) words: BTreeSet<String>,
}

impl EmbeddedReferences {
    pub(crate) fn scan(source: &str) -> Self {
        let mut specifiers = BTreeSet::new();
        collect_call_specifiers(source, &mut specifiers);
        for directive in NAMING_DIRECTIVES {
            for (at, _) in source.match_indices(directive) {
                let named = source[at + directive.len()..]
                    .trim_start_matches([' ', '\t', '"', '\''])
                    .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '*'))
                    .next()
                    .unwrap_or_default();
                if !named.is_empty() {
                    specifiers.insert(named.to_owned());
                }
            }
        }
        let words = if PROCESS_MARKERS.iter().any(|marker| source.contains(marker)) {
            words_of(source)
        } else {
            BTreeSet::new()
        };
        Self { specifiers, words }
    }
}

fn collect_call_specifiers(source: &str, specifiers: &mut BTreeSet<String>) {
    for (open, _) in source.match_indices('(') {
        let argument = source[open + 1..].trim_start();
        let Some(quote) = argument
            .chars()
            .next()
            .filter(|c| matches!(c, '"' | '\'' | '`'))
        else {
            continue;
        };
        if !names_module_callee(&source[..open]) {
            continue;
        }
        if let Some((specifier, _)) = argument[1..].split_once(quote)
            && !specifier.is_empty()
            && !specifier.contains(char::is_whitespace)
        {
            let path = specifier
                .split_once('?')
                .map_or(specifier, |(path, _)| path);
            specifiers.insert(path.to_owned());
        }
    }
}

/// `before` ends right before an opening parenthesis. A type argument list may sit in between, as
/// in `vi.importActual<Module>("pkg")`.
fn names_module_callee(before: &str) -> bool {
    let before = before.trim_end();
    if before.ends_with('>') {
        return true;
    }
    let callee = before
        .rsplit(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'))
        .next()
        .unwrap_or_default();
    MODULE_CALLEES.contains(&callee)
}

/// The words of one `package.json`, with the commands a script runner would execute kept apart.
#[derive(Debug, Default)]
pub(crate) struct PackageManifestWords {
    pub(crate) settings: BTreeSet<String>,
    pub(crate) scripts: BTreeSet<String>,
}

impl PackageManifestWords {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let Value::Object(manifest) = serde_json::from_str(raw).ok()? else {
            return None;
        };
        let mut words = Self::default();
        for (field, value) in &manifest {
            if field == "scripts" {
                words.scripts = words_of(&value.to_string());
            } else if !DESCRIPTIVE_MANIFEST_FIELDS.contains(&field.as_str()) {
                words.settings.extend(words_of(field));
                words.settings.extend(words_of(&value.to_string()));
            }
        }
        Some(words)
    }
}
