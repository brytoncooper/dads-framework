//! An npm `package-lock.json` (v2 or v3) indexed for receipt keys: given the package names and
//! command words a task can reach, the exact set of lock entries that decide what gets installed
//! for it.
//!
//! Names are followed rather than `node_modules` nesting: every installed copy of a reachable name
//! is included, so hoisting can never hide the copy a module actually resolves.

use crate::graph::external_package_name;
use crate::lockfile_parse::is_toolchain_package;
use crate::manifest_slice::canonical_json;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const NODE_MODULES: &str = "node_modules/";
const BIN_DIRECTORY: &str = "node_modules/.bin/";

/// Fields that describe how an entry came to be installed or who published it. npm rewrites the
/// flags whenever an unrelated dependent appears or disappears, so they are not install inputs.
const INCIDENTAL_FIELDS: &[&str] = &[
    "dev",
    "devOptional",
    "optional",
    "peer",
    "extraneous",
    "license",
    "funding",
    "deprecated",
];

const DEPENDENCY_FIELDS: &[&str] = &["dependencies", "optionalDependencies", "peerDependencies"];

/// Prefixes tools add to the short plugin names their configuration files use.
const SHORTHAND_PREFIXES: &[&str] = &[
    "babel-plugin-",
    "babel-preset-",
    "eslint-plugin-",
    "eslint-config-",
    "vitest-environment-",
    "jest-environment-",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockfileEntry {
    pub canonical: String,
    pub version: Option<String>,
    dependencies: Vec<String>,
    link_target: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LockfileIndex {
    lockfile_version: u64,
    entries: BTreeMap<String, LockfileEntry>,
    keys_by_name: BTreeMap<String, BTreeSet<String>>,
    keys_by_bin: BTreeMap<String, BTreeSet<String>>,
}

impl LockfileIndex {
    /// `None` for anything but a well-formed npm lockfile with a v2/v3 `packages` map.
    pub fn parse(raw: &str) -> Option<Self> {
        let document: Value = serde_json::from_str(raw).ok()?;
        let lockfile_version = document.get("lockfileVersion")?.as_u64()?;
        if !matches!(lockfile_version, 2 | 3) {
            return None;
        }
        let mut index = Self {
            lockfile_version,
            entries: BTreeMap::new(),
            keys_by_name: BTreeMap::new(),
            keys_by_bin: BTreeMap::new(),
        };
        for (key, value) in document.get("packages")?.as_object()? {
            // The root entry restates `package.json`, which every receipt key hashes itself.
            if !key.is_empty() {
                index.insert(key, value.as_object()?)?;
            }
        }
        Some(index)
    }

    pub fn lockfile_version(&self) -> u64 {
        self.lockfile_version
    }

    pub fn entry(&self, key: &str) -> Option<&LockfileEntry> {
        self.entries.get(key)
    }

    pub fn entries(&self) -> impl Iterator<Item = (&str, &LockfileEntry)> {
        self.entries
            .iter()
            .map(|(key, entry)| (key.as_str(), entry))
    }

    /// Lock keys of every global toolchain package, every package a word names, and everything
    /// those depend on. `None` when a workspace link points at an entry the lockfile lacks.
    pub fn reachable_keys<'a>(
        &'a self,
        words: impl IntoIterator<Item = &'a str>,
    ) -> Option<BTreeSet<&'a str>> {
        let mut reachable = BTreeSet::new();
        let mut pending: Vec<&str> = Vec::new();
        for (name, keys) in &self.keys_by_name {
            if is_toolchain_package(name) {
                pending.extend(keys.iter().map(String::as_str));
            }
        }
        for word in words {
            self.push_keys_named_by(word, &mut pending);
        }
        while let Some(key) = pending.pop() {
            if !reachable.insert(key) {
                continue;
            }
            let entry = self.entries.get(key)?;
            pending.extend(entry.link_target.as_deref());
            for dependency in &entry.dependencies {
                // An absent name is an uninstalled optional or peer dependency. Installing it
                // later adds an entry here, which changes the slice.
                push_all(self.keys_by_name.get(dependency), &mut pending);
            }
        }
        Some(reachable)
    }

    fn insert(&mut self, key: &str, fields: &Map<String, Value>) -> Option<()> {
        let installed_as = key
            .rfind(NODE_MODULES)
            .map(|at| &key[at + NODE_MODULES.len()..]);
        let declared_name = match fields.get("name") {
            Some(name) => Some(name.as_str()?),
            None => None,
        };
        // An npm alias (`"a": "npm:b@1"`) is imported as `a` but published as `b`.
        for name in installed_as.into_iter().chain(declared_name) {
            self.keys_by_name
                .entry(name.to_owned())
                .or_default()
                .insert(key.to_owned());
        }
        match fields.get("bin") {
            Some(Value::Object(binaries)) => {
                for binary in binaries.keys() {
                    self.keys_by_bin
                        .entry(binary.clone())
                        .or_default()
                        .insert(key.to_owned());
                }
            }
            // A bare string binary is named after its package, which a word already finds.
            None | Some(Value::String(_)) => {}
            Some(_) => return None,
        }
        let mut dependencies = Vec::new();
        for field in DEPENDENCY_FIELDS {
            if let Some(declared) = fields.get(*field) {
                dependencies.extend(declared.as_object()?.keys().cloned());
            }
        }
        let is_link = fields.get("link").and_then(Value::as_bool) == Some(true);
        let link_target = if is_link {
            Some(fields.get("resolved")?.as_str()?.to_owned())
        } else {
            None
        };
        let is_workspace_package = installed_as.is_none();
        let canonical: Map<String, Value> = fields
            .iter()
            .filter(|(name, _)| {
                let is_unused_dev_list = is_workspace_package && *name == "devDependencies";
                !is_unused_dev_list && !INCIDENTAL_FIELDS.contains(&name.as_str())
            })
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        self.entries.insert(
            key.to_owned(),
            LockfileEntry {
                canonical: canonical_json(&Value::Object(canonical)),
                version: fields
                    .get("version")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                dependencies,
                link_target,
            },
        );
        Some(())
    }

    /// A word may be a module specifier, a path into `node_modules`, a binary, an `npx` spec with
    /// a version, or a plugin shorthand.
    fn push_keys_named_by<'a>(&'a self, word: &str, pending: &mut Vec<&'a str>) {
        let word = word.trim_end_matches(['.', '/']);
        if let Some(at) = word.rfind(BIN_DIRECTORY) {
            let binary = &word[at + BIN_DIRECTORY.len()..];
            push_all(self.keys_by_bin.get(binary), pending);
            push_all(self.keys_by_name.get(binary), pending);
            return;
        }
        let specifier = word
            .rfind(NODE_MODULES)
            .map_or(word, |at| &word[at + NODE_MODULES.len()..]);
        let Some(package) = external_package_name(specifier).map(without_version) else {
            return;
        };
        push_all(self.keys_by_name.get(package), pending);
        if !specifier.contains('/') {
            push_all(self.keys_by_bin.get(package), pending);
            for prefix in SHORTHAND_PREFIXES {
                push_all(
                    self.keys_by_name.get(&format!("{prefix}{package}")),
                    pending,
                );
            }
        }
    }
}

fn without_version(package: &str) -> &str {
    match package.rfind('@') {
        Some(at) if at > 0 => &package[..at],
        _ => package,
    }
}

fn push_all<'a>(keys: Option<&'a BTreeSet<String>>, pending: &mut Vec<&'a str>) {
    pending.extend(keys.into_iter().flatten().map(String::as_str));
}
