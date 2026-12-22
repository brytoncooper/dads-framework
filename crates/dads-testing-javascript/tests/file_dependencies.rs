//! `"file:..."` dependencies as graph edges, and the `dad-test doctor` warning for the Vitest
//! configs that still import something unresolved.

use dads_testing_core::{
    DoctorResult, IssueSeverity, NativeRequest, Operation, PROTOCOL_SCHEMA_VERSION, PlanResult,
    execute_request_with_graph,
};
use dads_testing_javascript::{analyze_request, analyze_workspace_graph};
use std::error::Error;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

type TestResult = Result<(), Box<dyn Error>>;

const CONFIG: &str = "apps/app/vitest.config.mts";
const ENTRY: &str = "tools/my-pkg/index.mjs";
const SUBPATH: &str = "tools/my-pkg/lib/reporter.mjs";
const ROOT_FILE_DEPENDENCY: &str =
    r#"{ "name": "root", "devDependencies": { "@scope/my-pkg": "file:tools/my-pkg" } }"#;
const ROOT_WITHOUT_DEPENDENCY: &str = r#"{ "name": "root" }"#;

struct Workspace(PathBuf);

impl Workspace {
    /// An `app` whose Vitest config imports `@scope/my-pkg` and `@scope/my-pkg/reporter`, the
    /// package in `tools`, and an `other` project that uses neither.
    fn new(root_package_json: &str) -> Result<Self, Box<dyn Error>> {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let ws = Self(
            std::env::temp_dir().join(format!("dads-file-deps-{}-{id}/repo", std::process::id())),
        );
        ws.write("package.json", root_package_json)?;
        ws.write(
            "dads.testing.json",
            r#"{
  "schemaVersion": 1,
  "workspace": { "fullFallback": { "taskIds": ["app:test", "tools:test", "other:test"] } },
  "projects": [
    { "id": "app", "root": "apps/app", "fallbackDependencies": [] },
    { "id": "tools", "root": "tools", "fallbackDependencies": [] },
    { "id": "other", "root": "apps/other", "fallbackDependencies": [] }
  ],
  "tasks": [
    { "id": "app:test", "project": "app", "kind": "test", "execution": { "executable": "true" }, "dependsOn": [], "impact": { "mode": "reachability" } },
    { "id": "tools:test", "project": "tools", "kind": "test", "execution": { "executable": "true" }, "dependsOn": [], "impact": { "mode": "reachability" } },
    { "id": "other:test", "project": "other", "kind": "test", "execution": { "executable": "true" }, "dependsOn": [], "impact": { "mode": "reachability" } }
  ]
}"#,
        )?;
        ws.write(
            CONFIG,
            "import Sequencer from '@scope/my-pkg';\nimport { reporter } from '@scope/my-pkg/reporter';\nexport default { test: { sequence: { sequencer: Sequencer }, reporters: [reporter] } };\n",
        )?;
        ws.write("apps/app/src/app.test.ts", "export const app = 1;\n")?;
        ws.write("apps/other/src/other.test.ts", "export const other = 1;\n")?;
        ws.write("apps/other/src/unrelated.ts", "export const gone = 1;\n")?;
        ws.write(
            "tools/my-pkg/package.json",
            r#"{ "name": "@scope/my-pkg", "exports": { ".": "./index.mjs", "./reporter": "./lib/reporter.mjs" } }"#,
        )?;
        ws.write(ENTRY, "export default class Sequencer {}\n")?;
        ws.write(SUBPATH, "export const reporter = 'dot';\n")?;
        Ok(ws)
    }

    fn write(&self, rel: &str, content: &str) -> TestResult {
        let path = self.0.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        Ok(fs::write(path, content)?)
    }

    fn git(&self, args: &[&str]) -> TestResult {
        let output = Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@e.invalid"])
            .args(args)
            .current_dir(&self.0)
            .output()?;
        if output.status.success() {
            return Ok(());
        }
        Err(format!("git {args:?}: {}", String::from_utf8_lossy(&output.stderr)).into())
    }

    fn commit(&self) -> TestResult {
        self.git(&["init", "-q"])?;
        self.git(&["add", "-A"])?;
        self.git(&["commit", "-q", "-m", "baseline"])
    }

    /// What each import in the Vitest config resolved to, in source order.
    fn config_targets(&self) -> Result<Vec<Option<String>>, Box<dyn Error>> {
        Ok(analyze_workspace_graph(&self.0, None)
            .materialize_modules()
            .into_iter()
            .find(|module| module.path == CONFIG)
            .ok_or("the config must be a graph module")?
            .imports
            .into_iter()
            .map(|import| import.resolved_path)
            .collect())
    }

    fn unresolved_in_config(&self) -> usize {
        analyze_workspace_graph(&self.0, None)
            .uncertainties()
            .iter()
            .filter(|found| found.path == CONFIG && found.code == "unresolved-bare-module")
            .count()
    }

    fn request(&self, operation: Operation) -> NativeRequest {
        NativeRequest {
            schema_version: PROTOCOL_SCHEMA_VERSION,
            operation,
            workspace_root: self.0.to_string_lossy().into_owned(),
            ..NativeRequest::default()
        }
    }

    fn plan(&self) -> Result<PlanResult, Box<dyn Error>> {
        let request = self.request(Operation::Plan);
        let graph = analyze_request(&request).ok_or("graph must build")?;
        let response = execute_request_with_graph(request, Some(graph));
        Ok(response.result.ok_or("plan must succeed")?.plan)
    }

    fn doctor(&self) -> Result<DoctorResult, Box<dyn Error>> {
        let request = self.request(Operation::Doctor);
        let graph = analyze_request(&request).ok_or("graph must build")?;
        let response = execute_request_with_graph(request, Some(graph));
        Ok(response
            .result
            .and_then(|result| result.doctor)
            .ok_or("doctor must succeed")?)
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        if let Some(sandbox) = self.0.parent() {
            let _ = fs::remove_dir_all(sandbox);
        }
    }
}

fn selected(plan: &PlanResult) -> Vec<&str> {
    plan.tasks
        .iter()
        .filter(|task| task.decision == "run")
        .map(|task| task.id.as_str())
        .collect()
}

fn widened_after_delete(plan: &PlanResult) -> bool {
    plan.issues
        .iter()
        .any(|issue| issue.code == "unresolved-import-after-delete")
}

#[test]
fn exact_and_subpath_imports_become_edges_that_carry_target_edits() -> TestResult {
    for (entry, content) in [
        (ENTRY, "export default class Sequencer { sort() {} }\n"),
        (SUBPATH, "export const reporter = 'verbose';\n"),
    ] {
        let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
        ws.commit()?;
        assert_eq!(
            ws.config_targets()?,
            [Some(ENTRY.to_owned()), Some(SUBPATH.to_owned())]
        );
        assert_eq!(ws.unresolved_in_config(), 0);

        ws.write(entry, content)?;
        assert_eq!(selected(&ws.plan()?), ["app:test", "tools:test"], "{entry}");
    }
    Ok(())
}

#[test]
fn deleting_an_unrelated_file_only_widens_configs_with_unresolved_imports() -> TestResult {
    for (root_package_json, app_is_widened) in [
        (ROOT_WITHOUT_DEPENDENCY, true),
        (ROOT_FILE_DEPENDENCY, false),
    ] {
        let ws = Workspace::new(root_package_json)?;
        ws.commit()?;
        fs::remove_file(ws.0.join("apps/other/src/unrelated.ts"))?;

        let plan = ws.plan()?;
        assert_eq!(widened_after_delete(&plan), app_is_widened);
        assert_eq!(selected(&plan).contains(&"app:test"), app_is_widened);
        assert!(selected(&plan).contains(&"other:test"));
    }
    Ok(())
}

#[test]
fn deleting_the_target_still_widens_its_importer() -> TestResult {
    let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
    ws.commit()?;
    fs::remove_file(ws.0.join(ENTRY))?;
    let plan = ws.plan()?;
    assert!(widened_after_delete(&plan));
    assert!(selected(&plan).contains(&"app:test"));
    Ok(())
}

#[test]
fn missing_and_escaping_targets_stay_unresolved() -> TestResult {
    for target in [
        "file:tools/absent",
        "file:tools/my-pkg/index.mjs",
        "file:../outside",
        "file:tools/../../outside",
        "file:tools/escape-link",
        "file:/",
        "link:tools/my-pkg",
    ] {
        let ws = Workspace::new(&format!(
            r#"{{ "name": "root", "dependencies": {{ "@scope/my-pkg": "{target}" }} }}"#
        ))?;
        let outside = ws.0.with_file_name("outside");
        fs::create_dir_all(outside.join("lib"))?;
        fs::write(outside.join("index.mjs"), "export default 1;\n")?;
        fs::write(outside.join("reporter.mjs"), "export const reporter = 1;\n")?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, ws.0.join("tools/escape-link"))?;
        ws.commit()?;

        assert_eq!(ws.config_targets()?, [None, None], "{target}");
        assert_eq!(ws.unresolved_in_config(), 2, "{target}");
        fs::remove_file(ws.0.join("apps/other/src/unrelated.ts"))?;
        assert!(widened_after_delete(&ws.plan()?), "{target}");
    }
    Ok(())
}

#[test]
fn the_nearest_manifest_that_declares_the_package_decides_its_target() -> TestResult {
    let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
    ws.write("apps/app/local/index.ts", "export default 1;\n")?;
    ws.write("apps/app/local/reporter.ts", "export const reporter = 1;\n")?;
    ws.write(
        "apps/app/package.json",
        r#"{ "name": "app", "optionalDependencies": { "@scope/my-pkg": "file:./local" } }"#,
    )?;
    ws.commit()?;
    assert_eq!(
        ws.config_targets()?,
        [
            Some("apps/app/local/index.ts".to_owned()),
            Some("apps/app/local/reporter.ts".to_owned())
        ]
    );

    ws.write(
        "apps/app/package.json",
        r#"{ "name": "app", "dependencies": { "@scope/my-pkg": "^1.0.0" } }"#,
    )?;
    assert_eq!(ws.config_targets()?, [None, None]);
    Ok(())
}

#[test]
fn package_entries_prefer_runtime_sources_over_declarations() -> TestResult {
    let index = Some("tools/my-pkg/index.mjs");
    let types = Some("tools/my-pkg/types.d.ts");
    for (manifest, expected) in [
        (r#"{ "main": "index.mjs", "types": "types.d.ts" }"#, index),
        (r#"{ "module": "./index.mjs" }"#, index),
        ("{}", index),
        (
            r#"{ "name": "renamed", "exports": { "types": "./types.d.ts", "import": "./index.mjs" } }"#,
            index,
        ),
        (
            r#"{ "name": "renamed", "exports": { "types": "./types.d.ts" } }"#,
            types,
        ),
        // An unbuilt runtime entry must not be hidden behind its committed declarations.
        (
            r#"{ "name": "renamed", "exports": { "types": "./types.d.ts", "import": "./unbuilt.mjs" } }"#,
            None,
        ),
        (r#"{ "exports": "./index.mjs" }"#, None),
        ("not json", None),
    ] {
        let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
        ws.write("tools/my-pkg/package.json", manifest)?;
        ws.write("tools/my-pkg/types.d.ts", "export default class {}\n")?;
        ws.commit()?;
        let targets = ws.config_targets()?;
        assert_eq!(
            targets.first().and_then(Option::as_deref),
            expected,
            "{manifest}"
        );
    }

    let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
    fs::remove_file(ws.0.join(ENTRY))?;
    ws.write("tools/my-pkg/types.d.ts", "export default class {}\n")?;
    for (manifest, expected) in [
        (r#"{ "types": "types.d.ts" }"#, types),
        (r#"{ "main": "index.mjs", "types": "types.d.ts" }"#, None),
    ] {
        ws.write("tools/my-pkg/package.json", manifest)?;
        let targets = ws.config_targets()?;
        assert_eq!(targets.first().and_then(Option::as_deref), expected);
    }
    Ok(())
}

#[test]
fn build_output_resolves_only_when_git_can_see_it_change() -> TestResult {
    for (gitignore, expected) in [
        ("", Some("tools/my-pkg/dist/index.mjs".to_owned())),
        ("dist/\n", None),
    ] {
        let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
        ws.write(".gitignore", gitignore)?;
        ws.write(
            "tools/my-pkg/package.json",
            r#"{ "name": "@scope/my-pkg", "main": "dist/index.mjs" }"#,
        )?;
        ws.write("tools/my-pkg/dist/index.mjs", "export default 1;\n")?;
        ws.commit()?;
        assert_eq!(ws.config_targets()?.first(), Some(&expected));
    }
    Ok(())
}

#[test]
fn an_installed_copy_does_not_hide_the_workspace_source() -> TestResult {
    let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
    ws.write(".gitignore", "node_modules\n")?;
    ws.write(
        "node_modules/@scope/my-pkg/package.json",
        r#"{ "name": "@scope/my-pkg", "exports": { ".": "./index.mjs", "./reporter": "./index.mjs" } }"#,
    )?;
    ws.write(
        "node_modules/@scope/my-pkg/index.mjs",
        "export default 1;\n",
    )?;
    ws.commit()?;
    assert_eq!(
        ws.config_targets()?,
        [Some(ENTRY.to_owned()), Some(SUBPATH.to_owned())]
    );
    Ok(())
}

#[test]
fn path_aliases_outrank_file_dependencies() -> TestResult {
    let aliased = Some("libs/aliased.ts".to_owned());
    let entry = Some(ENTRY.to_owned());
    for (paths, expected) in [
        (r#"{ "@scope/my-pkg": ["./libs/aliased.ts"] }"#, aliased),
        (r#"{ "@scope/my-pkg": ["./libs/deleted.ts"] }"#, None),
        (r#"{ "@scope/*": ["./libs/*/index.ts"] }"#, entry),
    ] {
        let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
        ws.write("libs/aliased.ts", "export default 1;\n")?;
        ws.write(
            "tsconfig.json",
            &format!(r#"{{ "compilerOptions": {{ "paths": {paths} }} }}"#),
        )?;
        ws.commit()?;
        assert_eq!(ws.config_targets()?.first(), Some(&expected), "{paths}");
    }
    Ok(())
}

#[test]
fn repointing_a_file_dependency_selects_its_importers() -> TestResult {
    let lockfile = |directory: &str| {
        format!(
            r#"{{ "lockfileVersion": 3, "packages": {{ "": {{ "name": "root" }}, "node_modules/@scope/my-pkg": {{ "resolved": "{directory}", "link": true }} }} }}"#
        )
    };
    let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
    ws.write("package-lock.json", &lockfile("tools/my-pkg"))?;
    ws.write("tools/next/index.mjs", "export default 2;\n")?;
    ws.write("tools/next/reporter.mjs", "export const reporter = 2;\n")?;
    ws.commit()?;

    ws.write(
        "package.json",
        &ROOT_FILE_DEPENDENCY.replace("file:tools/my-pkg", "file:tools/next"),
    )?;
    ws.write("package-lock.json", &lockfile("tools/next"))?;
    assert_eq!(
        ws.config_targets()?.first(),
        Some(&Some("tools/next/index.mjs".to_owned()))
    );

    let plan = ws.plan()?;
    assert!(plan.issues.iter().any(|i| i.code == "lockfile-narrowed"));
    assert_eq!(selected(&plan), ["app:test"]);
    Ok(())
}

#[test]
fn doctor_warns_about_unresolved_vitest_config_imports_until_they_resolve() -> TestResult {
    let ws = Workspace::new(ROOT_WITHOUT_DEPENDENCY)?;
    // Unresolved imports outside a Vitest config are not this check's concern.
    ws.write("apps/other/src/loose.ts", "import '@scope/undeclared';\n")?;
    ws.commit()?;

    let broken = ws.doctor()?;
    assert!(broken.ok, "a warning must not fail doctor: {broken:?}");
    assert_eq!((broken.counts.errors, broken.counts.warnings), (0, 2));
    for (finding, line) in broken.findings.iter().zip([":1 ", ":2 "]) {
        assert_eq!(finding.code, "vitest-config-unresolved-import");
        assert_eq!(finding.severity, IssueSeverity::Uncertainty);
        assert_eq!(finding.project.as_deref(), Some("app"));
        assert_eq!(finding.path.as_deref(), Some(CONFIG));
        assert!(finding.message.contains(&format!("{CONFIG}{line}")));
        assert!(finding.message.contains("unresolved-import-after-delete"));
        assert!(finding.message.contains("@scope/my-pkg"));
        assert!(finding.fix.contains("tsconfig.paths.json"));
        assert!(finding.fix.contains("\"file:...\""));
    }

    ws.write("package.json", ROOT_FILE_DEPENDENCY)?;
    assert_eq!(ws.doctor()?.findings, []);

    ws.write("package.json", ROOT_WITHOUT_DEPENDENCY)?;
    ws.write("tsconfig.json", r#"{ "extends": "./tsconfig.paths.json" }"#)?;
    ws.write(
        "tsconfig.paths.json",
        r#"{ "compilerOptions": { "paths": {
            "@scope/my-pkg": ["./tools/my-pkg/index.mjs"],
            "@scope/my-pkg/*": ["./tools/my-pkg/lib/*.mjs"]
        } } }"#,
    )?;
    assert_eq!(ws.doctor()?.findings, []);
    Ok(())
}

#[test]
fn doctor_inspects_every_vitest_config_extension() -> TestResult {
    for extension in ["ts", "mts", "cts", "js", "mjs", "cjs"] {
        let ws = Workspace::new(ROOT_FILE_DEPENDENCY)?;
        let config = format!("apps/other/vitest.config.{extension}");
        ws.write(&config, "import './missing-setup';\nexport default {};\n")?;
        ws.commit()?;
        let findings = ws.doctor()?.findings;
        assert_eq!(findings.len(), 1, "{extension}: {findings:?}");
        assert_eq!(findings[0].path.as_deref(), Some(config.as_str()));
        assert!(!findings[0].fix.contains("file:"), "{}", findings[0].fix);
    }
    Ok(())
}
