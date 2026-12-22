//! The facts a receipt key is sliced by: which lockfile entries, tsconfig aliases, and import
//! records belong to one task, and when they are withheld because they cannot be proven.

use dads_testing_core::graph::{
    DependencyGraph, GraphUncertainty, GraphUncertaintyScope, ImportFact, ImportKind, ModuleNode,
    SourceSpan,
};
use dads_testing_core::{
    LockfileIndex, NativeRequest, Operation, PlanResult, TaskModuleClosure, TsconfigDocument,
    execute_request_with_graph,
};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};

type TestResult = Result<(), Box<dyn Error>>;

fn reachable(lockfile: &Value, words: &[&str]) -> Result<Vec<String>, Box<dyn Error>> {
    let index = LockfileIndex::parse(&lockfile.to_string()).ok_or("the lockfile must parse")?;
    let keys = index
        .reachable_keys(words.iter().copied())
        .ok_or("the closure must be bounded")?;
    Ok(keys.into_iter().map(str::to_owned).collect())
}

#[test]
fn a_package_reaches_every_installed_copy_of_everything_it_depends_on() -> TestResult {
    let lockfile = json!({ "lockfileVersion": 3, "packages": {
        "": { "dependencies": { "unrelated": "1" } },
        "node_modules/a": { "version": "1.0.0", "dependencies": { "b": "1" } },
        "node_modules/a/node_modules/b": { "version": "1.0.0", "optionalDependencies": { "c": "1" } },
        "node_modules/b": { "version": "2.0.0" },
        "node_modules/c": { "version": "1.0.0", "peerDependencies": { "d": "*", "absent": "*" } },
        "node_modules/d": { "version": "1.0.0" },
        "node_modules/unrelated": { "version": "1.0.0" }
    } });
    assert_eq!(
        reachable(&lockfile, &["a/subpath"])?,
        [
            "node_modules/a",
            "node_modules/a/node_modules/b",
            "node_modules/b",
            "node_modules/c",
            "node_modules/d",
        ]
    );
    assert_eq!(reachable(&lockfile, &[])?, Vec::<String>::new());
    Ok(())
}

#[test]
fn toolchain_binaries_shorthands_aliases_and_links_are_all_followed() -> TestResult {
    let lockfile = json!({ "lockfileVersion": 2, "packages": {
        "node_modules/typescript": { "version": "5.0.0" },
        "node_modules/@vitest/runner": { "version": "3.0.0" },
        "node_modules/tool-package": { "version": "1.0.0", "bin": { "tool": "bin.js" } },
        "node_modules/eslint-plugin-short": { "version": "1.0.0" },
        "node_modules/renamed": { "name": "published", "version": "1.0.0" },
        "node_modules/@acme/linked": { "resolved": "packages/linked", "link": true },
        "packages/linked": { "name": "@acme/linked", "dependencies": { "from-linked": "1" } },
        "node_modules/from-linked": { "version": "1.0.0" }
    } });
    let toolchain = ["node_modules/@vitest/runner", "node_modules/typescript"];
    assert_eq!(reachable(&lockfile, &[])?, toolchain);
    for (word, expected) in [
        ("tool", vec!["node_modules/tool-package"]),
        (
            "./node_modules/.bin/tool",
            vec!["node_modules/tool-package"],
        ),
        (
            "node_modules/tool-package/bin.js",
            vec!["node_modules/tool-package"],
        ),
        ("tool-package@1.0.0", vec!["node_modules/tool-package"]),
        ("short", vec!["node_modules/eslint-plugin-short"]),
        ("published", vec!["node_modules/renamed"]),
        (
            "@acme/linked",
            vec![
                "node_modules/@acme/linked",
                "node_modules/from-linked",
                "packages/linked",
            ],
        ),
    ] {
        let mut expected: Vec<&str> = expected.into_iter().chain(toolchain).collect();
        expected.sort_unstable();
        assert_eq!(reachable(&lockfile, &[word])?, expected, "{word}");
    }
    Ok(())
}

#[test]
fn an_entry_changes_with_what_is_installed_and_not_with_who_else_needs_it() -> TestResult {
    let canonical = |fields: Value| -> Result<String, Box<dyn Error>> {
        let raw = json!({ "lockfileVersion": 3, "packages": { "node_modules/a": fields } });
        let index = LockfileIndex::parse(&raw.to_string()).ok_or("the lockfile must parse")?;
        Ok(index
            .entry("node_modules/a")
            .ok_or("entry")?
            .canonical
            .clone())
    };
    let installed = canonical(json!({ "version": "1.0.0", "integrity": "x" }))?;
    let also_dev = canonical(json!({ "integrity": "x", "version": "1.0.0", "dev": true }))?;
    assert_eq!(installed, also_dev);
    let republished = canonical(json!({ "version": "1.0.0", "integrity": "y" }))?;
    assert_ne!(installed, republished);
    let scripted =
        canonical(json!({ "version": "1.0.0", "integrity": "x", "hasInstallScript": true }))?;
    assert_ne!(installed, scripted);
    Ok(())
}

#[test]
fn a_lockfile_that_is_not_npm_v2_or_v3_is_not_indexed() {
    for raw in [
        "",
        "{ not json",
        "[]",
        r#"{ "packages": {} }"#,
        r#"{ "lockfileVersion": 1, "packages": {} }"#,
        r#"{ "lockfileVersion": 4, "packages": {} }"#,
        r#"{ "lockfileVersion": 3 }"#,
        r#"{ "lockfileVersion": 3, "packages": { "node_modules/a": null } }"#,
        r#"{ "lockfileVersion": 3, "packages": { "node_modules/a": { "dependencies": [] } } }"#,
        r#"{ "lockfileVersion": 3, "packages": { "node_modules/a": { "link": true } } }"#,
    ] {
        assert!(LockfileIndex::parse(raw).is_none(), "{raw}");
    }
}

#[test]
fn a_link_to_a_missing_entry_leaves_the_closure_unbounded() -> TestResult {
    let raw = json!({ "lockfileVersion": 3, "packages": {
        "node_modules/linked": { "resolved": "packages/linked", "link": true }
    } });
    let index = LockfileIndex::parse(&raw.to_string()).ok_or("the lockfile must parse")?;
    assert!(index.reachable_keys(["linked"]).is_none());
    assert!(index.reachable_keys(["other"]).is_some());
    Ok(())
}

#[test]
fn tsconfig_aliases_are_separated_from_options_in_declaration_order() -> TestResult {
    let document = TsconfigDocument::parse(
        r#"{
            // comments and trailing commas are ordinary in a tsconfig
            "extends": "./base.json",
            "compilerOptions": {
                "strict": true,
                "paths": { "@z/*": ["z/*"], "@a": ["a"], "*": ["types/*"], "@z/deep": ["deep"], },
            },
        }"#,
    )
    .ok_or("the tsconfig must parse")?;
    let options: Vec<&str> = document
        .options()
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    assert_eq!(
        options,
        ["compilerOptions.paths", "compilerOptions.strict", "extends"]
    );
    let matched = |specifiers: &[&str]| -> Vec<String> {
        let specifiers: BTreeSet<String> = specifiers.iter().map(|s| (*s).to_owned()).collect();
        let paths = document.matched_paths(&specifiers);
        paths.iter().map(|(pattern, _)| pattern.clone()).collect()
    };
    assert_eq!(matched(&["@z/deep"]), ["@z/*", "*", "@z/deep"]);
    assert_eq!(matched(&["@a/nested"]), ["*"]);
    assert_eq!(matched(&[]), ["*"]);
    for raw in [
        "{ \"compilerOptions\": ",
        "[]",
        r#"{ "compilerOptions": [] }"#,
        r#"{ "compilerOptions": { "paths": ["a"] } }"#,
        r#"{ "compilerOptions": { "paths": { "a": "b" } } }"#,
        r#"{ "compilerOptions": { "paths": { "*/*": ["b"] } } }"#,
    ] {
        assert!(TsconfigDocument::parse(raw).is_none(), "{raw}");
    }
    Ok(())
}

struct TempWorkspace(PathBuf);

impl TempWorkspace {
    fn create(label: &str, manifest: &Value) -> Result<Self, Box<dyn Error>> {
        let path = std::env::temp_dir().join(format!("dads-key-in-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path)?;
        for project in ["app", "gen", "web"] {
            fs::create_dir_all(path.join(project))?;
        }
        fs::write(path.join("dads.testing.json"), manifest.to_string())?;
        Ok(Self(path))
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn manifest() -> Value {
    let task = |id: &str, project: &str, kind: &str, depends_on: &[&str]| {
        json!({
            "id": id, "project": project, "kind": kind,
            "execution": { "executable": "true" }, "dependsOn": depends_on,
            "impact": { "mode": "reachability", "paths": [] }
        })
    };
    json!({
        "schemaVersion": 1,
        "workspace": { "root": ".", "fullFallback": { "taskIds": ["app:test", "app:typecheck", "gen:build"] } },
        "projects": [
            { "id": "app", "root": "app", "fallbackDependencies": [] },
            { "id": "gen", "root": "gen", "fallbackDependencies": [] },
            { "id": "web", "root": "web", "fallbackDependencies": [] }
        ],
        "tasks": [
            task("app:test", "app", "test", &["gen:build"]),
            task("app:typecheck", "app", "typecheck", &[]),
            task("gen:build", "gen", "build", &[])
        ]
    })
}

fn module(path: &str, imports: &[(&str, Option<&str>)]) -> ModuleNode {
    ModuleNode {
        path: path.to_owned(),
        language: "typescript".to_owned(),
        declarations: Vec::new(),
        references: Vec::new(),
        imports: imports
            .iter()
            .map(|(specifier, resolved)| ImportFact {
                specifier: (*specifier).to_owned(),
                span: SourceSpan { start: 0, end: 1 },
                kind: ImportKind::Static,
                type_only: false,
                requested_symbols: BTreeSet::new(),
                namespace_import: true,
                reexport_all: false,
                reexport_namespace: None,
                resolved_path: resolved.map(str::to_owned),
                position: None,
                export_deps: None,
                member_reads: None,
            })
            .collect(),
    }
}

fn uncertainty(path: &str, code: &str) -> GraphUncertainty {
    GraphUncertainty {
        path: path.to_owned(),
        code: code.to_owned(),
        message: code.to_owned(),
        scope: GraphUncertaintyScope::ReachedModule,
        location: None,
    }
}

/// `app` imports one package, `gen` another, and `web` declares ambient types over a third.
fn modules() -> Vec<ModuleNode> {
    vec![
        module("app/index.ts", &[("from-app/sub?raw", None)]),
        module("gen/index.ts", &[("@scope/from-gen/sub", None)]),
        module("web/ambient.d.ts", &[("./types.js", Some("web/types.ts"))]),
        module("web/types.ts", &[("from-web", None)]),
    ]
}

fn plan(root: &Path, task: &str, graph: DependencyGraph) -> Result<PlanResult, Box<dyn Error>> {
    let response = execute_request_with_graph(
        NativeRequest {
            workspace_root: root.to_string_lossy().into_owned(),
            operation: Operation::Plan,
            only: true,
            task_ids: vec![task.to_owned()],
            ..NativeRequest::default()
        },
        Some(graph),
    );
    Ok(response.result.ok_or(format!("{:?}", response.error))?.plan)
}

fn closure_of(
    root: &Path,
    task: &str,
    graph: DependencyGraph,
) -> Result<Option<TaskModuleClosure>, Box<dyn Error>> {
    let plan = plan(root, task, graph)?;
    let decision = plan.tasks.into_iter().find(|decision| decision.id == task);
    let inputs = decision.and_then(|decision| decision.cache_inputs);
    Ok(inputs
        .ok_or("the task must have cache inputs")?
        .module_closure)
}

#[test]
fn a_closure_covers_prerequisites_and_the_ambient_types_a_compiler_loads() -> TestResult {
    let workspace = TempWorkspace::create("closure", &manifest())?;
    let graph = || DependencyGraph::new(modules(), Vec::new());

    let test = closure_of(&workspace.0, "app:test", graph())?.ok_or("a proven closure")?;
    assert_eq!(test.external_packages, ["@scope/from-gen", "from-app"]);
    assert_eq!(
        test.bare_specifiers,
        ["@scope/from-gen/sub", "from-app/sub"]
    );

    let typecheck =
        closure_of(&workspace.0, "app:typecheck", graph())?.ok_or("a proven closure")?;
    assert_eq!(typecheck.external_packages, ["from-app", "from-web"]);
    Ok(())
}

#[test]
fn a_prerequisite_or_ambient_module_that_cannot_be_enumerated_withholds_the_closure() -> TestResult
{
    let workspace = TempWorkspace::create("withheld", &manifest())?;
    let graph_with =
        |path: &str, code: &str| DependencyGraph::new(modules(), vec![uncertainty(path, code)]);
    let dynamic = "nonliteral-dynamic-import";

    let prerequisite = graph_with("gen/index.ts", dynamic);
    assert_eq!(closure_of(&workspace.0, "app:test", prerequisite)?, None);

    let ambient = graph_with("web/types.ts", "unresolved-local-module");
    assert_eq!(closure_of(&workspace.0, "app:typecheck", ambient)?, None);

    // A compiler never evaluates the computed specifier, so it hides nothing from a typecheck.
    let runtime_only = graph_with("web/types.ts", dynamic);
    assert!(closure_of(&workspace.0, "app:typecheck", runtime_only)?.is_some());
    Ok(())
}

#[test]
fn a_compiler_resolves_a_javascript_specifier_to_its_declaration_file() -> TestResult {
    let workspace = TempWorkspace::create("declaration", &manifest())?;
    let unresolved = || vec![uncertainty("web/types.ts", "unresolved-local-module")];
    let with_import = |specifier: &str| {
        let mut modules = modules();
        modules[3] = module("web/types.ts", &[(specifier, None)]);
        DependencyGraph::new(modules, unresolved())
    };
    let declared = with_import("./ambient.js");
    assert!(closure_of(&workspace.0, "app:typecheck", declared)?.is_some());
    let missing = with_import("./missing.js");
    assert_eq!(closure_of(&workspace.0, "app:typecheck", missing)?, None);
    Ok(())
}
