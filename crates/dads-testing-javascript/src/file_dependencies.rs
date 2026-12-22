//! `"file:..."` dependencies declared in workspace `package.json` files, resolved to their source
//! on disk so an importer gets a real graph edge even when `node_modules` is not installed.
//!
//! Runtime entries win over declaration files: an importer linked only to a committed `.d.ts`
//! would hide edits to the implementation behind it. Every case this cannot prove answers `None`,
//! which leaves the import unresolved.

use crate::workspace::normalize_lexical;
use oxc_resolver::{ResolveError, ResolveOptions, Resolver};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const INSTALLED_DEPENDENCY_BLOCKS: &[&str] =
    &["dependencies", "devDependencies", "optionalDependencies"];
const RUNTIME_EXTENSIONS: &[&str] = &[
    ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".json",
];
const TYPES_EXTENSIONS: &[&str] = &[".d.ts", ".d.mts", ".d.cts", ".ts", ".mts", ".cts"];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Declaration {
    File(String),
    /// Any other version specifier, or two blocks of one manifest that disagree.
    NotAFile,
}

#[derive(Debug)]
pub(crate) struct FileDependencyIndex {
    /// Manifest directory (`""` for the workspace root) to the packages it installs.
    declarations: HashMap<String, HashMap<String, Declaration>>,
    runtime_resolver: Resolver,
    types_resolver: Resolver,
}

impl Default for FileDependencyIndex {
    fn default() -> Self {
        Self {
            declarations: HashMap::new(),
            runtime_resolver: entry_resolver(
                &["node", "import", "default"],
                &["main", "module"],
                RUNTIME_EXTENSIONS,
            ),
            types_resolver: entry_resolver(
                &["types", "node", "import", "default"],
                &["types", "typings"],
                TYPES_EXTENSIONS,
            ),
        }
    }
}

impl FileDependencyIndex {
    pub(crate) fn ingest(&mut self, manifest_path: &str, manifest: &Map<String, Value>) {
        let directory = parent_directory(manifest_path).unwrap_or_default();
        let declared = self.declarations.entry(directory.to_owned()).or_default();
        for block in INSTALLED_DEPENDENCY_BLOCKS {
            let Some(Value::Object(dependencies)) = manifest.get(*block) else {
                continue;
            };
            for (package, version) in dependencies {
                let declaration = version
                    .as_str()
                    .and_then(|spec| spec.strip_prefix("file:"))
                    .map_or(Declaration::NotAFile, |target| {
                        Declaration::File(target.to_owned())
                    });
                declared
                    .entry(package.clone())
                    .and_modify(|existing| {
                        if *existing != declaration {
                            *existing = Declaration::NotAFile;
                        }
                    })
                    .or_insert(declaration);
            }
        }
    }

    /// The file `specifier` loads when the manifest governing `importer_path` declares `package`
    /// as a `"file:..."` dependency whose directory stays inside `canonical_root`.
    pub(crate) fn resolve_entry(
        &self,
        canonical_root: &Path,
        importer_path: &str,
        package: &str,
        specifier: &str,
    ) -> Option<PathBuf> {
        let (manifest_directory, target) = self.governing_file_target(importer_path, package)?;
        let requested = normalize_lexical(
            &canonical_root
                .join(manifest_directory)
                .join(Path::new(target)),
        );
        if !requested.starts_with(canonical_root) {
            return None;
        }
        let package_directory = requested.canonicalize().ok()?;
        if !package_directory.starts_with(canonical_root) || !package_directory.is_dir() {
            return None;
        }
        self.resolve_in_package(&package_directory, specifier.strip_prefix(package)?)
    }

    /// The nearest manifest that installs `package` decides what it is, as it does for npm; a
    /// nearer registry version therefore shadows a `"file:..."` entry above it.
    fn governing_file_target<'a>(
        &'a self,
        importer_path: &'a str,
        package: &str,
    ) -> Option<(&'a str, &'a str)> {
        let mut directory = parent_directory(importer_path);
        while let Some(current) = directory {
            if let Some(declaration) = self
                .declarations
                .get(current)
                .and_then(|declared| declared.get(package))
            {
                return match declaration {
                    Declaration::File(target) => Some((current, target)),
                    Declaration::NotAFile => None,
                };
            }
            directory = parent_directory(current);
        }
        None
    }

    /// `subpath` is empty for the package entry and starts with `/` otherwise.
    fn resolve_in_package(&self, package_directory: &Path, subpath: &str) -> Option<PathBuf> {
        let manifest = read_package_manifest(package_directory)?;
        if manifest
            .get("exports")
            .is_some_and(|field| !field.is_null())
        {
            // Node's package self-reference applies `exports` without a `node_modules` layout. It
            // is keyed by the package's own name, which an aliased dependency need not share.
            let own_name = manifest.get("name").and_then(Value::as_str)?;
            let own_specifier = format!("{own_name}{subpath}");
            return match resolve_path(&self.runtime_resolver, package_directory, &own_specifier) {
                Err(ResolveError::PackagePathNotExported { .. }) => {
                    resolve_path(&self.types_resolver, package_directory, &own_specifier).ok()
                }
                resolved => resolved.ok(),
            };
        }
        if !subpath.is_empty() {
            return resolve_path(
                &self.runtime_resolver,
                package_directory,
                &format!(".{subpath}"),
            )
            .ok();
        }
        let runtime_entry = resolve_path(&self.runtime_resolver, package_directory, ".").ok();
        let declares_runtime_entry = ["main", "module"]
            .iter()
            .any(|field| manifest.contains_key(*field));
        if runtime_entry.is_some() || declares_runtime_entry {
            return runtime_entry;
        }
        resolve_path(&self.types_resolver, package_directory, ".").ok()
    }
}

fn entry_resolver(conditions: &[&str], main_fields: &[&str], extensions: &[&str]) -> Resolver {
    let owned = |items: &[&str]| items.iter().map(|item| (*item).to_owned()).collect();
    Resolver::new(ResolveOptions {
        condition_names: owned(conditions),
        main_fields: owned(main_fields),
        extensions: owned(extensions),
        ..ResolveOptions::default()
    })
}

fn resolve_path(
    resolver: &Resolver,
    directory: &Path,
    specifier: &str,
) -> Result<PathBuf, ResolveError> {
    resolver
        .resolve(directory, specifier)
        .map(|resolution| resolution.path().to_path_buf())
}

/// A directory without a manifest still has index files; a manifest that cannot be read or parsed
/// proves nothing.
fn read_package_manifest(package_directory: &Path) -> Option<Map<String, Value>> {
    match fs::read_to_string(package_directory.join("package.json")) {
        Ok(raw) => match serde_json::from_str(&raw) {
            Ok(Value::Object(manifest)) => Some(manifest),
            _ => None,
        },
        Err(error) if error.kind() == ErrorKind::NotFound => Some(Map::new()),
        Err(_) => None,
    }
}

/// The directory holding a workspace-relative path, `""` at the root, and `None` above it.
fn parent_directory(path: &str) -> Option<&str> {
    if path.is_empty() {
        return None;
    }
    Some(path.rsplit_once('/').map_or("", |(directory, _)| directory))
}
