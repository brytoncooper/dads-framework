//! A module whose every hunk is attributed and reaches no export is proven, not uncertain. Only an
//! unattributed type-level hunk keeps the non-runtime channel closed.

use dads_testing_core::graph::{
    ChangedModuleEvidence, DependencyGraph, ImportFact, ImportKind, ModuleNode, Reachability,
    SourceSpan,
};
use std::collections::BTreeSet;

const LEAF: &str = "leaf.ts";
const IMPORTER: &str = "importer.ts";

fn module(path: &str, imports: Vec<ImportFact>) -> ModuleNode {
    ModuleNode {
        path: path.into(),
        language: "typescript".into(),
        declarations: Vec::new(),
        references: Vec::new(),
        imports,
    }
}

fn graph_with(evidence: ChangedModuleEvidence) -> DependencyGraph {
    let import = ImportFact {
        specifier: "./leaf".into(),
        span: SourceSpan { start: 0, end: 1 },
        kind: ImportKind::Runtime,
        type_only: false,
        requested_symbols: BTreeSet::from(["value".to_owned()]),
        namespace_import: false,
        reexport_all: false,
        reexport_namespace: None,
        resolved_path: Some(LEAF.into()),
        position: None,
        export_deps: None,
        member_reads: None,
    };
    DependencyGraph::new(
        vec![module(LEAF, Vec::new()), module(IMPORTER, vec![import])],
        Vec::new(),
    )
    .with_changed_module_evidence(vec![evidence])
}

fn attributed_without_exports() -> ChangedModuleEvidence {
    ChangedModuleEvidence {
        path: LEAF.into(),
        changed_exports: BTreeSet::new(),
        every_hunk_is_attributed: true,
        semantic_change: true,
        type_only_change: false,
        module_eval_changed: false,
        changed_type_exports: Some(BTreeSet::new()),
    }
}

fn assert_proven_local(reach: &Reachability) {
    assert_eq!(reach.paths, BTreeSet::from([LEAF.to_owned()]));
    assert!(
        reach.uncertainties.is_empty(),
        "unexpected uncertainty: {:?}",
        reach.uncertainties
    );
}

#[test]
fn complete_evidence_without_exports_stays_inside_the_changed_module() {
    let graph = graph_with(attributed_without_exports());
    assert_proven_local(&graph.symbol_reachability_runtime([LEAF.to_owned()]));
    assert_proven_local(&graph.symbol_reachability_from([LEAF.to_owned()]));
}

#[test]
fn unattributed_type_hunk_keeps_only_the_non_runtime_channel_uncertain() {
    let graph = graph_with(ChangedModuleEvidence {
        changed_type_exports: None,
        ..attributed_without_exports()
    });
    assert_proven_local(&graph.symbol_reachability_runtime([LEAF.to_owned()]));
    let all_channels = graph.symbol_reachability_from([LEAF.to_owned()]);
    assert!(
        all_channels
            .uncertainties
            .iter()
            .any(|uncertainty| uncertainty.code == "unattributed-module-change"),
        "type importers must fail closed: {all_channels:?}"
    );
}

#[test]
fn incomplete_evidence_without_exports_stays_uncertain_everywhere() {
    let graph = graph_with(ChangedModuleEvidence {
        every_hunk_is_attributed: false,
        ..attributed_without_exports()
    });
    for reach in [
        graph.symbol_reachability_runtime([LEAF.to_owned()]),
        graph.symbol_reachability_from([LEAF.to_owned()]),
    ] {
        assert!(!reach.uncertainties.is_empty());
    }
}
