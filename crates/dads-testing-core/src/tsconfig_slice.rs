//! One tsconfig read as receipt key inputs: every field outside `compilerOptions.paths`, and each
//! path alias separately, so a key can bind to only the aliases its module closure can match.

use crate::manifest_slice::canonical_json;
use crate::tsconfig_parse::{parse_tsconfig_jsonc, specifier_matches_alias, strip_jsonc};
use serde::Deserialize;
use serde::de::{MapAccess, Visitor};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TsconfigDocument {
    /// Field name (`extends`, `compilerOptions.strict`) and its canonical JSON value.
    options: Vec<(String, String)>,
    /// Alias pattern and its canonical JSON targets, in declaration order: TypeScript breaks ties
    /// between equally specific patterns by order, and other alias readers take the first match.
    paths: Vec<(String, String)>,
}

impl TsconfigDocument {
    /// `None` unless `raw` is clean JSONC with a well-formed `compilerOptions.paths`.
    pub fn parse(raw: &str) -> Option<Self> {
        let Value::Object(document) = parse_tsconfig_jsonc(raw)? else {
            return None;
        };
        let mut options = Vec::new();
        for (name, value) in &document {
            if name != "compilerOptions" {
                options.push((name.clone(), canonical_json(value)));
                continue;
            }
            for (option, value) in value.as_object()? {
                // Declaring `paths` at all replaces an extended config's `paths`, so its presence
                // is an option in its own right even when no alias in it is matched.
                let canonical = if option == "paths" {
                    "declared".to_owned()
                } else {
                    canonical_json(value)
                };
                options.push((format!("compilerOptions.{option}"), canonical));
            }
        }
        options.sort_by(|left, right| left.0.cmp(&right.0));
        let ordered: OrderedTsconfig = serde_json::from_str(&strip_jsonc(raw)?).ok()?;
        let mut paths = Vec::new();
        for (pattern, targets) in ordered.compiler_options.paths.0 {
            if pattern.matches('*').count() > 1 {
                return None;
            }
            paths.push((pattern, serde_json::to_string(&targets).ok()?));
        }
        Some(Self { options, paths })
    }

    pub fn options(&self) -> &[(String, String)] {
        &self.options
    }

    /// The aliases at least one of `specifiers` matches, in declaration order. A catch-all `*`
    /// alias can redirect any import, so it always counts as matched.
    pub fn matched_paths(&self, specifiers: &BTreeSet<String>) -> Vec<&(String, String)> {
        self.paths
            .iter()
            .filter(|(pattern, _)| {
                pattern == "*"
                    || specifiers
                        .iter()
                        .any(|specifier| specifier_matches_alias(specifier, pattern))
            })
            .collect()
    }
}

#[derive(Default, Deserialize)]
struct OrderedTsconfig {
    #[serde(default, rename = "compilerOptions")]
    compiler_options: OrderedCompilerOptions,
}

#[derive(Default, Deserialize)]
struct OrderedCompilerOptions {
    #[serde(default)]
    paths: OrderedPaths,
}

/// `compilerOptions.paths` in the order it was written, which a `serde_json` map does not keep.
#[derive(Default)]
struct OrderedPaths(Vec<(String, Vec<String>)>);

impl<'de> Deserialize<'de> for OrderedPaths {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_map(OrderedPathsVisitor)
    }
}

struct OrderedPathsVisitor;

impl<'de> Visitor<'de> for OrderedPathsVisitor {
    type Value = OrderedPaths;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a map of path aliases to target lists")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut entries = Vec::new();
        while let Some(entry) = map.next_entry()? {
            entries.push(entry);
        }
        Ok(OrderedPaths(entries))
    }
}
