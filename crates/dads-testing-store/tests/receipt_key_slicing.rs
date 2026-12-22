//! Which edits to the manifest, the tsconfigs, and the npm lockfile change one task's receipt key.

#[allow(dead_code)]
mod support;

use dads_testing_core::graph::{
    DependencyGraph, GraphUncertainty, GraphUncertaintyScope, ImportFact, ImportKind, SourceSpan,
};
use dads_testing_core::{
    NativeRequest, Operation, ReceiptKeyBreakdown, execute_request_with_graph_and_receipts,
};
use dads_testing_store::FileReceiptStore;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::error::Error;
use std::fs;
use support::{TempDir, commit_all, git, mod_node, write_file};

type TestResult = Result<(), Box<dyn Error>>;

/// `app` imports `@acme/lib` through an alias and `left` from npm; `left` depends on `deep`.
/// Nothing reaches `other`, `@acme/other`, or `unrelated`.
struct Workspace {
    directory: TempDir,
    has_unknown_dynamic_import: bool,
}

impl Workspace {
    fn create(label: &str) -> Result<Self, Box<dyn Error>> {
        let directory = TempDir::new(label)?;
        let root = &directory.0;
        git(root, &["init", "-q"])?;
        write_file(
            root,
            "packages/app/src/index.ts",
            "import { lib } from '@acme/lib';\nimport left from 'left';\nexport const app = [lib, left];\n",
        )?;
        write_file(root, "packages/lib/src/index.ts", "export const lib = 1;\n")?;
        write_file(root, "packages/other/src/index.ts", "export const o = 1;\n")?;
        let workspace = Self {
            directory,
            has_unknown_dynamic_import: false,
        };
        workspace.write_json("dads.testing.json", &manifest())?;
        workspace.write_json(
            "tsconfig.base.json",
            &json!({ "compilerOptions": { "strict": true, "target": "es2022" } }),
        )?;
        workspace.write_json("tsconfig.paths.json", &alias_config())?;
        workspace.write_json(
            "tsconfig.json",
            &json!({ "extends": "./tsconfig.paths.json" }),
        )?;
        workspace.write_json("package-lock.json", &lockfile())?;
        commit_all(&workspace.directory.0)?;
        Ok(workspace)
    }

    fn write_json(&self, path: &str, value: &Value) -> TestResult {
        write_file(&self.directory.0, path, &format!("{value:#}\n"))
    }

    fn edit(&self, path: &str, edit: impl FnOnce(&mut Value)) -> TestResult {
        let mut value = serde_json::from_slice(&fs::read(self.directory.0.join(path))?)?;
        edit(&mut value);
        self.write_json(path, &value)
    }

    fn graph(&self) -> DependencyGraph {
        let mut app = mod_node("packages/app/src/index.ts", &["app"], &[]);
        app.imports = vec![
            import(
                "@acme/lib",
                Some("packages/lib/src/index.ts"),
                ImportKind::Static,
            ),
            import("left", None, ImportKind::Static),
        ];
        let uncertainties = if self.has_unknown_dynamic_import {
            vec![GraphUncertainty {
                path: "packages/app/src/index.ts".to_owned(),
                code: "nonliteral-dynamic-import".to_owned(),
                message: "dynamic import".to_owned(),
                scope: GraphUncertaintyScope::WholeWorkspace,
                location: None,
            }]
        } else {
            Vec::new()
        };
        DependencyGraph::new(
            vec![
                app,
                mod_node("packages/lib/src/index.ts", &["lib"], &[]),
                mod_node("packages/other/src/index.ts", &["o"], &[]),
            ],
            uncertainties,
        )
    }

    fn explain(
        &self,
        task_id: &str,
        graph: Option<DependencyGraph>,
    ) -> Result<Explained, Box<dyn Error>> {
        let store = FileReceiptStore::for_cache_dir(&self.directory.0.join(".git/receipts"));
        let response = execute_request_with_graph_and_receipts(
            NativeRequest {
                workspace_root: self.directory.0.to_string_lossy().into_owned(),
                operation: Operation::Plan,
                only: true,
                task_ids: vec![task_id.to_owned()],
                explain_cache_keys: true,
                ..NativeRequest::default()
            },
            graph,
            Some(&store),
        );
        let result = response.result.ok_or(format!("{:?}", response.error))?;
        let task = result
            .cache_keys
            .ok_or("no cache keys")?
            .into_iter()
            .find(|task| task.task_id == task_id)
            .ok_or("task was not explained")?;
        let explained = task.explained.ok_or("task has no key")?;
        Ok(Explained {
            key: explained.key,
            breakdown: explained.breakdown,
        })
    }

    fn app(&self) -> Result<Explained, Box<dyn Error>> {
        self.explain("app:test", Some(self.graph()))
    }

    /// The components of `app:test`'s key that `edit` changes. The key itself has to agree.
    fn changed_by(
        &self,
        path: &str,
        edit: impl FnOnce(&mut Value),
    ) -> Result<Vec<&'static str>, Box<dyn Error>> {
        let original = fs::read(self.directory.0.join(path))?;
        let before = self.app()?;
        self.edit(path, edit)?;
        assert_ne!(
            original,
            fs::read(self.directory.0.join(path))?,
            "the edit must change the file"
        );
        let after = self.app()?;
        fs::write(self.directory.0.join(path), original)?;
        assert_eq!(
            self.app()?.key,
            before.key,
            "restoring must restore the key"
        );
        let changed = before.components_differing_from(&after);
        assert_eq!(changed.is_empty(), before.key == after.key);
        Ok(changed)
    }
}

struct Explained {
    key: String,
    breakdown: ReceiptKeyBreakdown,
}

impl Explained {
    fn components_differing_from(&self, other: &Self) -> Vec<&'static str> {
        self.breakdown
            .components()
            .into_iter()
            .zip(other.breakdown.components())
            .filter(|((_, mine), (_, theirs))| mine.digest != theirs.digest)
            .map(|((name, _), _)| name)
            .collect()
    }

    fn entry_names(&self, component: &str) -> Vec<String> {
        self.breakdown
            .components()
            .into_iter()
            .filter(|(name, _)| *name == component)
            .flat_map(|(_, component)| component.entries.iter().map(|entry| entry.name.clone()))
            .collect()
    }
}

fn import(specifier: &str, resolved: Option<&str>, kind: ImportKind) -> ImportFact {
    ImportFact {
        specifier: specifier.to_owned(),
        span: SourceSpan { start: 0, end: 1 },
        kind,
        type_only: false,
        requested_symbols: BTreeSet::new(),
        namespace_import: true,
        reexport_all: false,
        reexport_namespace: None,
        resolved_path: resolved.map(str::to_owned),
        position: None,
        export_deps: None,
        member_reads: None,
    }
}

fn manifest() -> Value {
    let task = |id: &str, project: &str| {
        json!({
            "id": id, "project": project, "kind": "test",
            "execution": { "executable": "true", "args": ["--once"], "env": { "MODE": "ci" } },
            "dependsOn": [], "impact": { "mode": "reachability", "paths": [] }
        })
    };
    json!({
        "schemaVersion": 1,
        "workspace": {
            "root": ".",
            "fullFallback": { "taskIds": ["app:test", "other:test"] },
            "boundaries": { "depConstraints": [] }
        },
        "projects": [
            { "id": "app", "root": "packages/app", "fallbackDependencies": ["lib"] },
            { "id": "lib", "root": "packages/lib", "fallbackDependencies": [] },
            { "id": "other", "root": "packages/other", "fallbackDependencies": [] }
        ],
        "tasks": [task("app:test", "app"), task("other:test", "other")]
    })
}

fn alias_config() -> Value {
    json!({
        "extends": "./tsconfig.base.json",
        "compilerOptions": {
            "paths": {
                "@acme/lib": ["./packages/lib/src/index.ts"],
                "@acme/other": ["./packages/other/src/index.ts"]
            }
        }
    })
}

fn lockfile() -> Value {
    json!({
        "name": "acme", "lockfileVersion": 3, "requires": true,
        "packages": {
            "": { "name": "acme", "devDependencies": { "typescript": "^5.0.0", "vitest": "^3.0.0" } },
            "node_modules/left": {
                "version": "1.0.0", "integrity": "sha512-left", "dependencies": { "deep": "^1.0.0" }
            },
            "node_modules/deep": { "version": "1.0.0", "integrity": "sha512-deep" },
            "node_modules/unrelated": { "version": "1.0.0", "integrity": "sha512-unrelated" },
            "node_modules/typescript": { "version": "5.0.0", "integrity": "sha512-ts" },
            "node_modules/vitest": {
                "version": "3.0.0", "integrity": "sha512-vitest", "dependencies": { "chai": "^5.0.0" }
            },
            "node_modules/chai": { "version": "5.0.0", "integrity": "sha512-chai" }
        }
    })
}

fn bump(package: &str) -> impl FnOnce(&mut Value) {
    let key = format!("node_modules/{package}");
    move |lockfile| {
        lockfile["packages"][&key]["version"] = json!("9.9.9");
        lockfile["packages"][&key]["integrity"] = json!("sha512-bumped");
    }
}

const UNCHANGED: Vec<&str> = Vec::new();

#[test]
fn manifest_edits_outside_the_task_preserve_its_key() -> TestResult {
    let workspace = Workspace::create("manifest-unrelated")?;
    let boundaries = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["workspace"]["boundaries"]["depConstraints"] = json!([
            { "sourceTag": "*", "notDependOnLibsWithTags": ["legacy"] }
        ]);
    })?;
    assert_eq!(boundaries, UNCHANGED);
    let unrelated_task = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["tasks"][1]["execution"]["env"]["MODE"] = json!("local");
        manifest["tasks"][1]["execution"]["args"] = json!(["--twice"]);
    })?;
    assert_eq!(unrelated_task, UNCHANGED);
    let new_project = workspace.changed_by("dads.testing.json", |manifest| {
        if let Some(projects) = manifest["projects"].as_array_mut() {
            projects.push(json!({
                "id": "extra", "root": "packages/other/src", "fallbackDependencies": []
            }));
        }
    })?;
    assert_eq!(new_project, UNCHANGED);
    Ok(())
}

#[test]
fn manifest_edits_to_the_task_or_its_project_change_its_key() -> TestResult {
    let workspace = Workspace::create("manifest-own")?;
    let env = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["tasks"][0]["execution"]["env"]["MODE"] = json!("local");
    })?;
    assert_eq!(env, ["env", "manifestSlice"]);
    let args = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["tasks"][0]["execution"]["args"] = json!(["--twice"]);
    })?;
    assert_eq!(args, ["taskCommand", "manifestSlice"]);
    let impact = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["tasks"][0]["impact"]["paths"] = json!(["packages/other/src/index.ts"]);
    })?;
    assert_eq!(impact, ["manifestSlice", "impactFiles"]);
    let ignored = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["workspace"]["ignorePaths"] = json!(["docs/**"]);
    })?;
    assert_eq!(ignored, ["manifestSlice"]);
    Ok(())
}

#[test]
fn a_task_that_reads_the_manifest_binds_to_all_of_it() -> TestResult {
    let workspace = Workspace::create("manifest-reader")?;
    workspace.edit("dads.testing.json", |manifest| {
        manifest["tasks"][0]["execution"]["args"] = json!(["dad-test", "check-boundaries"]);
    })?;
    let unrelated_task = workspace.changed_by("dads.testing.json", |manifest| {
        manifest["tasks"][1]["execution"]["args"] = json!(["--twice"]);
    })?;
    assert_eq!(unrelated_task, ["manifestSlice"]);
    Ok(())
}

#[test]
fn only_aliases_the_closure_imports_and_compiler_options_change_the_key() -> TestResult {
    let workspace = Workspace::create("tsconfig")?;
    let added = workspace.changed_by("tsconfig.paths.json", |config| {
        config["compilerOptions"]["paths"]["@acme/new"] = json!(["./packages/other/src/index.ts"]);
    })?;
    assert_eq!(added, UNCHANGED);
    let renamed = workspace.changed_by("tsconfig.paths.json", |config| {
        if let Some(paths) = config["compilerOptions"]["paths"].as_object_mut()
            && let Some(targets) = paths.remove("@acme/other")
        {
            paths.insert("@acme/renamed".to_owned(), targets);
        }
    })?;
    assert_eq!(renamed, UNCHANGED);

    let referenced = workspace.changed_by("tsconfig.paths.json", |config| {
        config["compilerOptions"]["paths"]["@acme/lib"] = json!(["./packages/other/src/index.ts"]);
    })?;
    assert_eq!(referenced, ["tsconfigPaths"]);
    let shadowing = workspace.changed_by("tsconfig.paths.json", |config| {
        config["compilerOptions"]["paths"]["@acme/*"] = json!(["./packages/other/src/*"]);
    })?;
    assert_eq!(shadowing, ["tsconfigPaths"]);
    let option_beside_paths = workspace.changed_by("tsconfig.paths.json", |config| {
        config["compilerOptions"]["baseUrl"] = json!(".");
    })?;
    assert_eq!(option_beside_paths, ["tsconfigOptions"]);
    let inherited_option = workspace.changed_by("tsconfig.base.json", |config| {
        config["compilerOptions"]["strict"] = json!(false);
    })?;
    assert_eq!(inherited_option, ["tsconfigOptions"]);
    Ok(())
}

#[test]
fn only_packages_the_closure_or_toolchain_reaches_change_the_key() -> TestResult {
    let workspace = Workspace::create("lockfile")?;
    let unrelated = workspace.changed_by("package-lock.json", bump("unrelated"))?;
    assert_eq!(unrelated, UNCHANGED);
    for reached in ["left", "deep", "typescript", "vitest", "chai"] {
        let changed = workspace.changed_by("package-lock.json", bump(reached))?;
        assert_eq!(changed, ["lockfilePackages"], "{reached}");
    }
    // The same transitive package at another depth is what `left` now loads.
    let nested = workspace.changed_by("package-lock.json", |lockfile| {
        lockfile["packages"]["node_modules/left/node_modules/deep"] = json!({ "version": "1.0.1" });
    })?;
    assert_eq!(nested, ["lockfilePackages"]);
    Ok(())
}

#[test]
fn a_package_named_only_in_the_command_or_a_tool_config_is_reached() -> TestResult {
    let workspace = Workspace::create("lockfile-named")?;
    workspace.edit("dads.testing.json", |manifest| {
        manifest["tasks"][0]["execution"]["args"] = json!(["--import=unrelated"]);
    })?;
    assert_eq!(
        workspace.changed_by("package-lock.json", bump("unrelated"))?,
        ["lockfilePackages"]
    );
    workspace.write_json("dads.testing.json", &manifest())?;
    write_file(
        &workspace.directory.0,
        "vitest.config.ts",
        "import plugin from 'unrelated/plugin';\nexport default { plugins: [plugin()] };\n",
    )?;
    assert_eq!(
        workspace.changed_by("package-lock.json", bump("unrelated"))?,
        ["lockfilePackages"]
    );
    Ok(())
}

#[test]
fn without_a_proven_closure_the_key_binds_to_whole_files() -> TestResult {
    let mut workspace = Workspace::create("no-closure")?;
    let sliced = workspace.app()?;
    assert!(
        !sliced
            .entry_names("lockfilePackages")
            .contains(&"package-lock.json".to_owned())
    );
    workspace.edit("dads.testing.json", |manifest| {
        manifest["tasks"][0]["impact"] = json!({ "mode": "project", "paths": [] });
    })?;
    for graph in [None, Some(DependencyGraph::default())] {
        let whole = workspace.explain("app:test", graph)?;
        assert_eq!(
            whole.entry_names("lockfilePackages"),
            ["package-lock.json"],
            "the lockfile must be hashed whole"
        );
        assert_eq!(
            whole.entry_names("tsconfigOptions"),
            ["tsconfig.base.json", "tsconfig.json", "tsconfig.paths.json"]
        );
        assert!(whole.entry_names("tsconfigPaths").is_empty());
    }
    // An import nothing can resolve statically leaves the closure open.
    workspace.has_unknown_dynamic_import = true;
    workspace.edit("dads.testing.json", |manifest| {
        manifest["workspace"]["dynamicImportScopes"] =
            json!({ "packages/app/src/index.ts": ["packages/lib"] });
    })?;
    let scoped = workspace.app()?;
    assert_eq!(
        scoped.entry_names("lockfilePackages"),
        ["package-lock.json"]
    );
    assert!(scoped.entry_names("tsconfigPaths").is_empty());
    workspace.edit("dads.testing.json", |manifest| {
        manifest["workspace"]["dynamicImportScopes"] = json!({});
    })?;
    assert!(
        workspace.app().is_err(),
        "a closure that cannot be bounded has no key at all"
    );
    Ok(())
}

#[test]
fn an_unparseable_lockfile_or_paths_table_is_hashed_whole() -> TestResult {
    let workspace = Workspace::create("malformed")?;
    let root = &workspace.directory.0;
    for unusable in [
        "{ not json".to_owned(),
        json!({ "lockfileVersion": 1, "dependencies": {} }).to_string(),
        json!({ "lockfileVersion": 4, "packages": {} }).to_string(),
        json!({ "lockfileVersion": 3, "packages": { "node_modules/left": 7 } }).to_string(),
    ] {
        write_file(root, "package-lock.json", &unusable)?;
        let before = workspace.app()?;
        assert_eq!(
            before.entry_names("lockfilePackages"),
            ["package-lock.json"],
            "{unusable}"
        );
        write_file(root, "package-lock.json", &format!("{unusable} "))?;
        assert_ne!(before.key, workspace.app()?.key, "any byte must matter");
    }
    workspace.write_json("package-lock.json", &lockfile())?;

    workspace.edit("tsconfig.paths.json", |config| {
        config["compilerOptions"]["paths"] = json!(["not", "a", "table"]);
    })?;
    assert_eq!(
        workspace.app()?.entry_names("tsconfigOptions"),
        ["tsconfig.base.json", "tsconfig.json", "tsconfig.paths.json"]
    );
    write_file(root, "tsconfig.paths.json", "{ \"compilerOptions\": ")?;
    assert!(
        workspace.app().is_err(),
        "a tsconfig whose extends chain is unknown has no key at all"
    );
    Ok(())
}

#[test]
fn a_malformed_manifest_never_yields_a_key() -> TestResult {
    let workspace = Workspace::create("malformed-manifest")?;
    write_file(&workspace.directory.0, "dads.testing.json", "{ not json")?;
    assert!(workspace.app().is_err());
    Ok(())
}

#[test]
fn slicing_never_hides_an_edit_to_a_module_in_the_closure() -> TestResult {
    let workspace = Workspace::create("sources")?;
    let before = workspace.app()?;
    write_file(
        &workspace.directory.0,
        "packages/lib/src/index.ts",
        "export const lib = 2;\n",
    )?;
    let edited = workspace.app()?;
    assert_ne!(before.key, edited.key);
    write_file(
        &workspace.directory.0,
        "packages/other/src/index.ts",
        "export const o = 2;\n",
    )?;
    assert_eq!(edited.key, workspace.app()?.key);
    Ok(())
}

#[test]
fn a_plan_file_recorded_for_other_sources_binds_the_key_to_whole_files() -> TestResult {
    let workspace = Workspace::create("stale-plan")?;
    let root = &workspace.directory.0;
    let request = |operation: Operation| NativeRequest {
        workspace_root: root.to_string_lossy().into_owned(),
        operation,
        ..NativeRequest::default()
    };
    write_file(root, "packages/app/src/new.ts", "export const added = 1;\n")?;
    write_file(
        root,
        "packages/other/src/new.ts",
        "export const added = 1;\n",
    )?;
    let planned = execute_request_with_graph_and_receipts(
        request(Operation::Plan),
        Some(workspace.graph()),
        None,
    );
    let plan = planned.result.ok_or("no plan")?.plan;
    assert_eq!(
        plan.counts.skip_proven_unaffected, 0,
        "only a plan that runs everything is accepted once the workspace has moved on"
    );
    write_file(root, ".git/plan.json", &serde_json::to_string(&plan)?)?;
    let store = FileReceiptStore::for_cache_dir(&root.join(".git/receipts"));
    let lockfile_entries = || -> Result<Vec<String>, Box<dyn Error>> {
        let response = execute_request_with_graph_and_receipts(
            NativeRequest {
                plan_file: Some(root.join(".git/plan.json").to_string_lossy().into_owned()),
                explain_cache_keys: true,
                ..request(Operation::Run)
            },
            None,
            Some(&store),
        );
        let result = response.result.ok_or(format!("{:?}", response.error))?;
        let keys = result.cache_keys.ok_or("no cache keys")?;
        let app = keys.into_iter().find(|task| task.task_id == "app:test");
        let explained = app.and_then(|task| task.explained).ok_or("no key")?;
        let entries = explained.breakdown.lockfile_packages.entries;
        Ok(entries.into_iter().map(|entry| entry.name).collect())
    };
    assert!(lockfile_entries()?.contains(&"node_modules/left".to_owned()));
    write_file(
        root,
        "packages/app/src/index.ts",
        "import unrelated from 'unrelated';\nexport const app = unrelated;\n",
    )?;
    assert_eq!(lockfile_entries()?, ["package-lock.json"]);
    Ok(())
}
