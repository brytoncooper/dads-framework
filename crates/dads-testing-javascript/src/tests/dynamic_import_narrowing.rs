//! Which `await import("./target")` forms name exact exports, and which keep the
//! `ambiguous-cross-file-import` widening.

use super::fixtures::{commit_fixture, request};
use crate::analyze_request;
use dads_testing_core::graph::{ImportKind, Reachability};
use std::collections::BTreeSet;
use std::fs::{create_dir_all, remove_dir_all, write};

struct DynamicImportOutcome {
    requested: BTreeSet<String>,
    after_alpha_changed: Reachability,
}

impl DynamicImportOutcome {
    fn is_ambiguous(&self) -> bool {
        self.after_alpha_changed
            .uncertainties
            .iter()
            .any(|uncertainty| uncertainty.code == "ambiguous-cross-file-import")
    }

    fn reaches_importer(&self) -> bool {
        self.after_alpha_changed.paths.contains("src/importer.ts")
    }
}

/// Analyzes one importer of `./target`, then changes only the `alpha` export of the target.
fn outcome_for(importer: &str) -> DynamicImportOutcome {
    let root = std::env::temp_dir().join(format!(
        "dads-testing-javascript-dynamic-forms-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    let _ = remove_dir_all(&root);
    create_dir_all(root.join("src")).expect("fixture source directory must be created");
    let target = "export const alpha = 1;\nexport const beta = 2;\nexport const gamma = 3;\n";
    write(root.join("src/target.ts"), target).expect("fixture target must be written");
    write(root.join("src/importer.ts"), importer).expect("fixture importer must be written");
    commit_fixture(&root);
    write(
        root.join("src/target.ts"),
        target.replace("alpha = 1", "alpha = 9"),
    )
    .expect("fixture target must be changed");
    let graph = analyze_request(&request(&root)).expect("fixture must analyze");
    let requested = graph
        .materialize_modules()
        .into_iter()
        .find(|module| module.path == "src/importer.ts")
        .expect("importer must be indexed")
        .imports
        .into_iter()
        .find(|import| import.kind == ImportKind::Dynamic)
        .expect("dynamic import must be indexed")
        .requested_symbols;
    let after_alpha_changed = graph.symbol_reachability_runtime(["src/target.ts".to_owned()]);
    remove_dir_all(root).expect("fixture must be removed");
    DynamicImportOutcome {
        requested,
        after_alpha_changed,
    }
}

fn in_async_function(body: &str) -> String {
    format!(
        "declare function use(...values: unknown[]): void;\nlet foo: unknown;\nlet bar: unknown;\nlet key = 'alpha' as const;\nexport async function run() {{\n{body}\n}}\n"
    )
}

fn assert_narrows(body: &str, expected: &[&str]) {
    let outcome = outcome_for(&in_async_function(body));
    let expected = expected
        .iter()
        .map(|name| (*name).to_owned())
        .collect::<BTreeSet<_>>();
    assert_eq!(outcome.requested, expected, "{body}");
    assert!(!outcome.is_ambiguous(), "{body} must not widen");
    assert_eq!(
        outcome.reaches_importer(),
        expected.contains("alpha"),
        "{body} must be reached exactly when it reads `alpha`"
    );
}

fn assert_widens(importer: &str) {
    let outcome = outcome_for(importer);
    assert!(
        outcome.requested.is_empty(),
        "{importer} must not claim exact names: {:?}",
        outcome.requested
    );
    assert!(outcome.is_ambiguous(), "{importer} must widen");
}

#[test]
fn assignment_destructuring_names_exact_exports() {
    for (body, expected) in [
        (
            "({ alpha: foo } = await import('./target'));",
            &["alpha"][..],
        ),
        ("({ beta: foo } = await import('./target'));", &["beta"]),
        (
            "({ alpha: foo, beta: bar = 1 } = await import('./target'));",
            &["alpha", "beta"],
        ),
        ("({ 'beta': foo } = await import('./target'));", &["beta"]),
        (
            "({ beta: foo } = (await import('./target')) as { beta: number });",
            &["beta"],
        ),
        (
            "let beta: number; ({ beta } = await import('./target')); use(beta);",
            &["beta"],
        ),
        (
            "let gamma: number; ({ gamma = 1 } = await import('./target')); use(gamma);",
            &["gamma"],
        ),
    ] {
        assert_narrows(body, expected);
    }
}

#[test]
fn assignment_destructuring_that_can_observe_more_exports_widens() {
    for body in [
        "let rest; ({ alpha: foo, ...rest } = await import('./target')); use(rest);",
        "({ [key]: foo } = await import('./target'));",
        "({} = await import('./target'));",
        "foo = await import('./target');",
        // The assignment evaluates to the whole namespace.
        "foo = ({ beta: bar } = await import('./target'));",
        "return ({ beta: bar } = await import('./target'));",
        "use(({ beta: bar } = await import('./target')));",
    ] {
        assert_widens(&in_async_function(body));
    }
}

#[test]
fn direct_member_access_names_the_one_export() {
    for (body, expected) in [
        ("return (await import('./target')).alpha;", &["alpha"][..]),
        ("return (await import('./target')).beta;", &["beta"]),
        ("return (await import('./target')).beta();", &["beta"]),
        ("return (await import('./target'))?.beta;", &["beta"]),
        (
            "return ((await import('./target')) as any).beta.nested;",
            &["beta"],
        ),
    ] {
        assert_narrows(body, expected);
    }
}

#[test]
fn computed_or_mutating_member_access_widens() {
    for body in [
        "return (await import('./target'))[key];",
        "return (await import('./target') as any)['alpha' + key];",
        "((await import('./target')) as any).alpha = 1;",
        "delete ((await import('./target')) as any).alpha;",
        "return (await import('./target'));",
    ] {
        assert_widens(&in_async_function(body));
    }
}

#[test]
fn const_namespace_with_only_static_reads_names_exact_exports() {
    for (body, expected) in [
        (
            "const mod = await import('./target'); return mod.beta;",
            &["beta"][..],
        ),
        (
            "const mod = await import('./target'); mod.beta(); return mod.gamma;",
            &["beta", "gamma"],
        ),
        (
            "const mod = await import('./target'); const { alpha, beta: b = 2 } = mod; use(alpha, b);",
            &["alpha", "beta"],
        ),
        (
            "const mod = await import('./target'); return () => mod.beta;",
            &["beta"],
        ),
    ] {
        assert_narrows(body, expected);
    }
}

#[test]
fn escaping_const_namespace_widens() {
    for body in [
        "const mod = await import('./target'); use(mod);",
        "const mod = await import('./target'); mod.beta; return mod;",
        "const mod = await import('./target'); return { mod };",
        "const mod = await import('./target'); return { ...mod };",
        "const mod = await import('./target'); const alias = mod; return alias.beta;",
        "const mod = await import('./target'); foo = mod;",
        "const mod = await import('./target'); return mod[key];",
        "const mod = await import('./target'); return Object.keys(mod);",
        "const mod = await import('./target'); for (const name in mod) use(name);",
        "const mod = await import('./target'); return 'beta' in mod;",
        "const mod = await import('./target'); const { beta, ...rest } = mod; return rest;",
        "const mod: any = await import('./target'); mod.beta = 1;",
        "const mod: any = await import('./target'); mod.beta++;",
        "const mod: any = await import('./target'); [mod.beta] = [1];",
        "const mod: any = await import('./target'); delete mod.beta;",
        "const mod = await import('./target');",
        "let mod = await import('./target'); return mod.beta;",
        "let mod: any = await import('./target'); mod = {}; return mod.beta;",
        "var mod = await import('./target'); return mod.beta;",
    ] {
        assert_widens(&in_async_function(body));
    }
}

#[test]
fn exported_namespace_widens_because_other_modules_can_read_any_export() {
    assert_widens("export const mod = await import('./target');\nexport const one = mod.beta;\n");
    assert_widens("const mod = await import('./target');\nexport { mod };\nmod.beta;\n");
    assert_widens("const mod = await import('./target');\nmod.beta;\nexport default mod;\n");
}
