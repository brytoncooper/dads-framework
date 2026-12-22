//! Edits that emit no JavaScript keep `typecheck` and `lint` but skip `kind: "test"`. Anything that
//! can change emitted code still runs the tests.

use dads_testing_core::{
    NativeRequest, Operation, PROTOCOL_SCHEMA_VERSION, execute_request_with_graph,
};
use dads_testing_javascript::analyze_request;
use std::collections::BTreeSet;
use std::error::Error;
use std::fs::{create_dir_all, remove_dir_all, write};
use std::path::{Path, PathBuf};
use std::process::Command;

type TestResult = Result<(), Box<dyn Error>>;

const RUNTIME: &str = "export function value() { return 1; }\n";

fn git(root: &Path, args: &[&str]) -> TestResult {
    let status = Command::new("git").current_dir(root).args(args).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("git {args:?} failed").into())
    }
}

fn manifest() -> String {
    let tasks = ["lib", "app"]
        .iter()
        .flat_map(|project| {
            ["typecheck", "lint", "test"].map(|kind| {
                format!(
                    r#"{{ "id": "{project}:{kind}", "project": "{project}", "kind": "{kind}", "execution": {{ "executable": "true" }}, "dependsOn": [], "impact": {{ "mode": "reachability" }} }}"#
                )
            })
        })
        .collect::<Vec<_>>()
        .join(",\n");
    format!(
        r#"{{
  "schemaVersion": 1,
  "workspace": {{ "fullFallback": {{ "taskIds": ["lib:typecheck", "lib:lint", "lib:test", "app:typecheck", "app:lint", "app:test"] }} }},
  "projects": [
    {{ "id": "lib", "root": "lib", "fallbackDependencies": [] }},
    {{ "id": "app", "root": "app", "fallbackDependencies": ["lib"] }}
  ],
  "tasks": [{tasks}]
}}"#
    )
}

/// `app` reads both the type `T` and the runtime `value` of `lib`.
fn committed_workspace(lib: &str) -> Result<PathBuf, Box<dyn Error>> {
    let root = std::env::temp_dir().join(format!(
        "dads-js-type-only-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    let _ = remove_dir_all(&root);
    create_dir_all(root.join("lib"))?;
    create_dir_all(root.join("app"))?;
    write(root.join("dads.testing.json"), manifest())?;
    write(root.join("lib/index.ts"), lib)?;
    write(
        root.join("lib/dep.ts"),
        "export const dep = 1;\nexport type Dep = number;\n",
    )?;
    write(
        root.join("app/index.ts"),
        "import { value, type T } from '../lib';\nexport const read = (input: T) => [input, value];\n",
    )?;
    git(&root, &["init", "--quiet"])?;
    git(&root, &["config", "user.name", "Test"])?;
    git(&root, &["config", "user.email", "test@example.com"])?;
    git(&root, &["add", "."])?;
    git(&root, &["commit", "--quiet", "-m", "init"])?;
    Ok(root)
}

fn selected_tasks(root: &Path) -> Result<BTreeSet<String>, Box<dyn Error>> {
    let request = NativeRequest {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        operation: Operation::Plan,
        workspace_root: root.display().to_string(),
        ..NativeRequest::default()
    };
    let graph = analyze_request(&request);
    let response = execute_request_with_graph(request, graph);
    let plan = response
        .result
        .map(|result| result.plan)
        .ok_or_else(|| format!("plan failed: {:?}", response.error))?;
    Ok(plan
        .tasks
        .into_iter()
        .filter(|task| task.decision == "run")
        .map(|task| task.id)
        .collect())
}

fn selected_after_edit(before: &str, after: &str) -> Result<BTreeSet<String>, Box<dyn Error>> {
    let root = committed_workspace(before)?;
    write(root.join("lib/index.ts"), after)?;
    let selected = selected_tasks(&root)?;
    remove_dir_all(root)?;
    Ok(selected)
}

fn assert_skips_tests(before: &str, after: &str) -> TestResult {
    let selected = selected_after_edit(before, after)?;
    for id in ["lib:typecheck", "lib:lint"] {
        assert!(
            selected.contains(id),
            "{after}\nmust run {id}: {selected:?}"
        );
    }
    for id in ["lib:test", "app:test"] {
        assert!(
            !selected.contains(id),
            "{after}\nmust skip {id}: {selected:?}"
        );
    }
    Ok(())
}

fn assert_runs_tests(before: &str, after: &str) -> TestResult {
    let selected = selected_after_edit(before, after)?;
    for id in ["lib:typecheck", "lib:lint", "lib:test"] {
        assert!(
            selected.contains(id),
            "{after}\nmust run {id}: {selected:?}"
        );
    }
    Ok(())
}

#[test]
fn exported_type_and_interface_edits_reach_importers_without_running_tests() -> TestResult {
    for (before, after) in [
        ("export type T = string;", "export type T = number;"),
        (
            "export interface T { id: string }",
            "export interface T { id: number }",
        ),
        (
            "type Inner = 1;\nexport type T = Inner;",
            "type Inner = 2;\nexport type T = Inner;",
        ),
    ] {
        let (before, after) = (
            format!("{before}\n{RUNTIME}"),
            format!("{after}\n{RUNTIME}"),
        );
        assert_skips_tests(&before, &after)?;
        let selected = selected_after_edit(&before, &after)?;
        for id in ["app:typecheck", "app:lint"] {
            assert!(selected.contains(id), "{after}\nmust run {id}");
        }
    }
    Ok(())
}

#[test]
fn erased_syntax_inside_runtime_statements_skips_tests() -> TestResult {
    let t = "export type T = string;\n";
    for (before, after) in [
        (
            "export const value: number = 1;",
            "export const value: number | string = 1;",
        ),
        (
            "export const value = 1;",
            "export const value = 1 as const;",
        ),
        (
            "export const value = { a: 1 };",
            "export const value = { a: 1 } satisfies object;",
        ),
        (
            "export function value(input: string) { return input; }",
            "export function value<V>(input: V): V { return input; }",
        ),
        (
            "import { dep } from './dep';\nexport const value = () => dep;",
            "import { dep, type Dep } from './dep';\nexport const value = () => dep;",
        ),
        (
            "import {\n  dep,\n} from './dep';\nexport const value = () => dep;",
            "import {\n  dep,\n  type Dep,\n} from './dep';\nexport const value = () => dep;",
        ),
        (
            "export const value = 1;",
            "import type { Dep } from './dep';\nexport type { Dep };\nexport const value = 1;",
        ),
    ] {
        assert_skips_tests(&format!("{t}{before}\n"), &format!("{t}{after}\n"))?;
    }
    Ok(())
}

#[test]
fn several_annotations_on_one_line_skip_tests_until_emitted_code_differs() -> TestResult {
    let source = |line: &str| format!("export type T = string;\n{line}\n{RUNTIME}");
    let before =
        source("export function join(a: string, b: string): string { return a + 'x y' + b; }");
    assert_skips_tests(
        &before,
        &source("export function join(a: number, b: number): string { return a + 'x y' + b; }"),
    )?;
    for changed in [
        "export function join(a: number, c: number): string { return a + 'x y' + b; }",
        "export function join(a: number, b: number): string { return a + 'xy' + b; }",
        "export function join(a: number, b: number = 1): string { return a + 'x y' + b; }",
    ] {
        assert_runs_tests(&before, &source(changed))?;
    }
    // Same letters and same tree shape, but a getter became a method.
    assert_runs_tests(
        &source("export class C { get size(): number { return 1; } }"),
        &source("export class C { getsize(): string { return 1; } }"),
    )?;
    // A directive belongs to no statement.
    assert_runs_tests(
        "'use client'; type P = 1; export type T = P;\nexport const value = 1;\n",
        "'use server'; type P = 2; export type T = P;\nexport const value = 1;\n",
    )
}

#[test]
fn new_type_only_and_declaration_files_skip_tests() -> TestResult {
    for (path, source) in [
        ("lib/types.ts", "export interface Added { id: string }\n"),
        ("lib/added.d.ts", "export declare const added: number;\n"),
    ] {
        let root = committed_workspace(&format!("export type T = string;\n{RUNTIME}"))?;
        write(root.join(path), source)?;
        let selected = selected_tasks(&root)?;
        assert!(selected.contains("lib:typecheck"), "{path}: {selected:?}");
        assert!(!selected.contains("lib:test"), "{path}: {selected:?}");
        assert!(!selected.contains("app:test"), "{path}: {selected:?}");
        remove_dir_all(root)?;
    }
    Ok(())
}

#[test]
fn type_syntax_that_emits_javascript_runs_tests() -> TestResult {
    let t = "export type T = string;\n";
    for (before, after) in [
        ("export enum E { A = 1 }", "export enum E { A = 2 }"),
        (
            "export const enum E { A = 1 }",
            "export const enum E { A = 2 }",
        ),
        (
            "export namespace N { export const x = 1; }",
            "export namespace N { export const x = 2; }",
        ),
        (
            "export class C { constructor(x: string) { x; } }",
            "export class C { constructor(private x: string) { x; } }",
        ),
        (
            "export class C { constructor(private x: string) {} }",
            "export class C { constructor(private x: number) {} }",
        ),
        (
            "declare const dec: any;\nexport class C { @dec x: string = ''; }",
            "declare const dec: any;\nexport class C { @dec x: number = ''; }",
        ),
        (
            "declare const dec: any;\nexport class C {}",
            "declare const dec: any;\n@dec\nexport class C {}",
        ),
    ] {
        assert_runs_tests(
            &format!("{t}{before}\n{RUNTIME}"),
            &format!("{t}{after}\n{RUNTIME}"),
        )?;
    }
    Ok(())
}

#[test]
fn mixed_type_and_runtime_hunks_run_tests() -> TestResult {
    let before = format!("export type T = string;\n{RUNTIME}");
    // One hunk that edits both, then two separate hunks.
    let adjacent = "export type T = number;\nexport function value() { return 2; }\n";
    assert_runs_tests(&before, adjacent)?;
    let separated = "export type T = string;\n// one\n// two\nexport const value = 1;\n";
    assert_runs_tests(
        separated,
        &separated.replace("string", "number").replace("= 1", "= 2"),
    )
}

#[test]
fn erased_edits_that_drop_runtime_bindings_run_tests() -> TestResult {
    let t = "export type T = string;\n";
    for (before, after) in [
        (
            "import { dep } from './dep';\nexport type D = typeof dep;",
            "import type { dep } from './dep';\nexport type D = typeof dep;",
        ),
        (
            "class K {}\nexport { K };",
            "class K {}\nexport type { K };",
        ),
        (
            "const one = 1, two = 2;\nexport { one, two };",
            "const one = 1, two = 2;\nexport { one, type two };",
        ),
    ] {
        assert_runs_tests(
            &format!("{t}{before}\n{RUNTIME}"),
            &format!("{t}{after}\n{RUNTIME}"),
        )?;
    }
    Ok(())
}

#[test]
fn removing_type_syntax_that_separated_two_statements_runs_tests() -> TestResult {
    // Without `as number`, the second line becomes a call on `1`'s right-hand side.
    let source = |first: &str| {
        format!(
            "export type T = string;\nconst one = () => 1;\nconst two = {first}\n(one);\n{RUNTIME}"
        )
    };
    assert_runs_tests(&source("one;"), &source("one"))?;
    assert_runs_tests(
        &format!("export type T = string;\nlet x = 1\ntype U = 1\n(x)\n{RUNTIME}"),
        &format!("export type T = string;\nlet x = 1\n(x)\n{RUNTIME}"),
    )
}
