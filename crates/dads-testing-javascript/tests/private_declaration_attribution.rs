//! Edits to module-private declarations behind a barrel reach only the exports that use them, and
//! real top-level side effects still fail closed.

use dads_testing_core::graph::{ChangedModuleEvidence, Reachability};
use dads_testing_core::{NativeRequest, Operation, PROTOCOL_SCHEMA_VERSION};
use dads_testing_javascript::analyze_request;
use std::collections::BTreeSet;
use std::error::Error;
use std::fs::{create_dir_all, remove_dir_all, write};
use std::path::Path;
use std::process::Command;

type TestResult = Result<(), Box<dyn Error>>;

/// `a` reaches `FOO` through two private helpers; `b` never does.
const HELPERS_AND_EXPORTS: &str = "
function readFoo() { return FOO; }
const viaHelper = () => readFoo();
export function a() { return viaHelper(); }
export function b() { return 0; }
";

struct Outcome {
    evidence: ChangedModuleEvidence,
    runtime: Reachability,
    all_channels: Reachability,
}

fn git(root: &Path, args: &[&str]) -> TestResult {
    let status = Command::new("git").current_dir(root).args(args).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("git {args:?} failed").into())
    }
}

fn outcome_of_edit(before: &str, after: &str) -> Result<Outcome, Box<dyn Error>> {
    let root = std::env::temp_dir().join(format!(
        "dads-js-private-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    let _ = remove_dir_all(&root);
    create_dir_all(root.join("src"))?;
    for (path, source) in [
        ("src/leaf.ts", before),
        (
            "src/dep.ts",
            "export const dep = 1;\nexport const other = 2;\n",
        ),
        ("src/index.ts", "export { a, b } from './leaf';\n"),
        (
            "src/a.ts",
            "import { a } from './index';\nexport const usesA = a;\n",
        ),
        (
            "src/b.ts",
            "import { b } from './index';\nexport const usesB = b;\n",
        ),
    ] {
        write(root.join(path), source)?;
    }
    git(&root, &["init", "--quiet"])?;
    git(&root, &["config", "user.name", "Test"])?;
    git(&root, &["config", "user.email", "test@example.com"])?;
    git(&root, &["add", "."])?;
    git(&root, &["commit", "--quiet", "-m", "init"])?;
    write(root.join("src/leaf.ts"), after)?;
    let graph = analyze_request(&NativeRequest {
        schema_version: PROTOCOL_SCHEMA_VERSION,
        operation: Operation::Plan,
        workspace_root: root.display().to_string(),
        ..NativeRequest::default()
    })
    .ok_or("fixture must analyze")?;
    let evidence = graph
        .changed_module_evidences()
        .into_iter()
        .find(|change| change.path == "src/leaf.ts")
        .ok_or("changed module must have evidence")?;
    let outcome = Outcome {
        evidence,
        runtime: graph.symbol_reachability_runtime(["src/leaf.ts".to_owned()]),
        all_channels: graph.symbol_reachability_from(["src/leaf.ts".to_owned()]),
    };
    remove_dir_all(root)?;
    Ok(outcome)
}

fn with_exports(private_declarations: &str) -> String {
    format!("{private_declarations}\n{HELPERS_AND_EXPORTS}")
}

fn assert_reaches_exactly(before: &str, after: &str, exports: &[&str]) -> TestResult {
    let outcome = outcome_of_edit(before, after)?;
    let expected = exports
        .iter()
        .map(|name| (*name).to_owned())
        .collect::<BTreeSet<_>>();
    assert!(outcome.evidence.every_hunk_is_attributed, "{after}");
    assert_eq!(outcome.evidence.changed_exports, expected, "{after}");
    assert!(!outcome.evidence.module_eval_changed, "{after}");
    for reach in [&outcome.runtime, &outcome.all_channels] {
        assert!(
            reach.uncertainties.is_empty(),
            "{after}\nmust not widen: {:?}",
            reach.uncertainties
        );
        for name in ["a", "b"] {
            assert_eq!(
                reach.paths.contains(&format!("src/{name}.ts")),
                expected.contains(name),
                "{after}\nreach of the `{name}` importer: {:?}",
                reach.paths
            );
        }
    }
    Ok(())
}

/// Every importer runs, whether through the module-evaluation channel or through widening.
fn assert_fails_closed(before: &str, after: &str) -> TestResult {
    let outcome = outcome_of_edit(before, after)?;
    let reaches_both =
        ["src/a.ts", "src/b.ts"].map(|path| outcome.runtime.paths.contains(path)) == [true, true];
    assert!(
        outcome.evidence.module_eval_changed || !outcome.evidence.every_hunk_is_attributed,
        "{after}\nmust not be proven pure: {:?}",
        outcome.evidence
    );
    assert!(
        reaches_both || !outcome.runtime.uncertainties.is_empty(),
        "{after}\nmust reach every importer: {:?}",
        outcome.runtime
    );
    Ok(())
}

#[test]
fn private_pure_constants_reach_only_the_export_that_uses_them() -> TestResult {
    for (before, after) in [
        (
            "const FOO = new Set(['x']);",
            "const FOO = new Set(['x', 'y']);",
        ),
        (
            "const FOO = new Map([['k', 1]]);",
            "const FOO = new Map([['k', 2]]);",
        ),
        (
            "const FOO = new RegExp('^a$', 'i');",
            "const FOO = new RegExp('^b$', 'i');",
        ),
        ("const FOO = /^a$/i;", "const FOO = /^b$/i;"),
        ("const FOO = Symbol('a');", "const FOO = Symbol('b');"),
        (
            "const FOO = Object.freeze(['a']);",
            "const FOO = Object.freeze(['a', 'b']);",
        ),
        (
            "const FOO = Object.freeze({ a: new Set(['x']), b: new Map([['k', 1]]) });",
            "const FOO = Object.freeze({ a: new Set(['x', 'y']), b: new Map([['k', 1]]) });",
        ),
        (
            "const FOO = { retry: 1, nested: [1] };",
            "const FOO = { retry: 2, nested: [1] };",
        ),
        (
            "const FOO = ['a'] as const;",
            "const FOO = ['a', 'b'] as const satisfies readonly string[];",
        ),
        ("const FOO = 60 * 60 * 1000;", "const FOO = 60 * 60 * 2000;"),
        (
            "const P = 'p';\nconst FOO = `${P}-x`;",
            "const P = 'p';\nconst FOO = `${P}-y`;",
        ),
        (
            "const S = ['p'];\nconst FOO = new Set([...S, 'x']);",
            "const S = ['p', 'q'];\nconst FOO = new Set([...S, 'x']);",
        ),
        (
            "const FOO = (v: number) => v;",
            "const FOO = (v: number) => v + 1;",
        ),
        (
            "class FOO extends Error {}",
            "class FOO extends Error { code = 1; }",
        ),
        ("enum FOO { A = 1 }", "enum FOO { A = 2 }"),
    ] {
        assert_reaches_exactly(&with_exports(before), &with_exports(after), &["a"])?;
    }
    Ok(())
}

#[test]
fn adding_a_private_helper_reaches_only_its_users() -> TestResult {
    assert_reaches_exactly(
        &with_exports("const FOO = 1;"),
        &with_exports(
            "const EXTRA = new Set<string>(['z']);\nfunction pick() { return EXTRA; }\nconst FOO = () => pick();",
        ),
        &["a"],
    )
}

#[test]
fn unused_private_declarations_reach_no_export() -> TestResult {
    let before = with_exports("const FOO = 1;");
    for unused in [
        "const EXTRA = new Set<string>(['z']);",
        "const X = 1, Y = 2;",
        "function idle() { return missing(); }\ndeclare function missing(): number;",
        ";",
    ] {
        let after = with_exports(&format!("{unused}\nconst FOO = 1;"));
        assert_reaches_exactly(&before, &after, &[])?;
    }
    Ok(())
}

#[test]
fn one_declarator_of_a_shared_statement_does_not_speak_for_its_neighbours() -> TestResult {
    let source = |x: u8, y: u8| {
        format!(
            "const X = {x},\n  Y = {y};\nexport const a = () => X;\nexport const b = () => Y;\n"
        )
    };
    assert_reaches_exactly(&source(1, 1), &source(2, 1), &["a"])?;
    assert_reaches_exactly(&source(1, 1), &source(1, 2), &["b"])
}

#[test]
fn top_level_side_effects_fail_closed() -> TestResult {
    let before = with_exports("const FOO = 1;");
    for after in [
        "const FOO = 1;\nconsole.log(FOO);",
        "const FOO = 1;\nglobalThis.flag = FOO;",
        "const FOO = 1;\nArray.prototype.extra = FOO;",
        "import * as dep from './dep';\nconst FOO = 1;\nObject.assign(dep, {});",
        "import { dep } from './dep';\nconst FOO = dep.value;",
        "const FOO = make();\nfunction make() { return 1; }",
        "const FOO = [make()];\nfunction make() { return 1; }",
        "const FOO = Symbol.for('shared');",
        "const FOO = new RegExp('(');",
        "const FOO = new Map([1] as never);",
        "const FOO = new Set(globalThis.values);",
        "const FOO = Object.freeze(globalThis);",
        "const FOO = { ...{ get x() { throw new Error('read'); } } };",
        "const FOO = `${globalThis.name}`;",
        "class Set { constructor() { globalThis.count = 1; } }\nconst FOO = new Set();",
    ] {
        assert_fails_closed(&before, &with_exports(after))?;
    }
    Ok(())
}

#[test]
fn unwrapping_a_deferred_call_fails_closed() -> TestResult {
    let source = |wrapper: &str| {
        format!(
            "const FOO = {wrapper}make();\nfunction make() {{ return 1; }}\n{HELPERS_AND_EXPORTS}"
        )
    };
    assert_fails_closed(&source("() => "), &source(""))
}

#[test]
fn import_then_export_barrel_forwards_the_changed_export() -> TestResult {
    assert_reaches_exactly(
        "import { dep } from './dep';\nexport { dep as a };\nexport const b = 1;\n",
        "import { other as dep } from './dep';\nexport { dep as a };\nexport const b = 1;\n",
        &["a"],
    )
}
