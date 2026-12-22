//! Sound per-declaration, private-helper, import-line, and module-evaluation attribution.
//!
//! Directly implements the algorithms formally verified in:
//! - `proofs/dad-test/DadTest/PrivateHelper.lean` (including per-node `EffectModuleIR`)
//! - `proofs/dad-test/DadTest/NamespaceAndImports.lean` (Part B, Theorems 4–7)

use crate::diff_hunks::ChangedSpot;
use crate::intra_file_deps::{
    build_intra_file_graph, collect_bare_export_spans, collect_pure_top_level_decls,
    map_nodes_to_export_names,
};
use crate::intra_file_purity::PurityContext;
use crate::module_statement_spans::{
    bound_import_ownership_spans, collect_export_all_spans, collect_runtime_import_specifiers,
    has_bare_side_effect_import, inert_spans, named_export_ownership_spans,
    reexport_from_ownership_spans, shared_statement_spans, statement_ownership_spans,
};
use crate::statement_touches::{SideContext, attribute_spots_against_side};
use crate::top_level_classification::classify_top_level_statements;
use oxc_allocator::Allocator;
use oxc_parser::Parser;
use oxc_semantic::SemanticBuilder;
use oxc_span::SourceType;
use std::collections::BTreeSet;
use std::path::Path;

pub(crate) struct ModuleHunkAttribution {
    pub(crate) changed_exports: BTreeSet<String>,
    pub(crate) module_eval_changed: bool,
}

/// Returns `true` iff `source` parses cleanly, has zero top-level side effects (respecting
/// `/*#__PURE__*/`, unshadowed pure built-ins, and `pure_factories`), and contains no bare
/// side-effect runtime imports (`import "./x"`).
pub(crate) fn is_pure_top_level_module(
    source: &str,
    path: &Path,
    pure_factories: &[String],
) -> bool {
    let Ok(source_type) = SourceType::from_path(path) else {
        return false;
    };
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if parsed.panicked || !parsed.diagnostics.is_empty() {
        return false;
    }
    let semantic = SemanticBuilder::new()
        .with_build_nodes(true)
        .with_check_syntax_error(true)
        .build(&parsed.program);
    if !semantic.diagnostics.is_empty() {
        return false;
    }
    !has_bare_side_effect_import(&parsed.program)
        && collect_pure_top_level_decls(&parsed.program, &semantic.semantic, pure_factories)
            .is_some()
}

/// Soundly attributes all non-erased old/new diff ranges for a tracked module across BOTH
/// baseline and current ASTs, computing both `changed_exports` and `module_eval_changed`.
/// Returns `None` on parse/semantic failure, `export *` edits, or uncovered bytes (fail-closed).
pub(crate) fn attribute_module_hunks_with_eval(
    baseline_source: Option<&str>,
    current_source: &str,
    path: &Path,
    (old_spots, new_spots): (&[ChangedSpot], &[ChangedSpot]),
    pure_factories: &[String],
    include_type_only: bool,
) -> Option<ModuleHunkAttribution> {
    let current = analyze_side_hunks(
        current_source,
        path,
        new_spots,
        pure_factories,
        include_type_only,
    )?;
    let mut changed_exports = current.changed_exports;
    let mut module_eval_changed = current.module_eval_changed;
    if let Some(baseline) = baseline_source {
        let old = analyze_side_hunks(baseline, path, old_spots, pure_factories, include_type_only)?;
        changed_exports.extend(old.changed_exports);
        module_eval_changed |= old.module_eval_changed;
        if old.runtime_import_specifiers != current.runtime_import_specifiers {
            module_eval_changed = true;
        }
    }
    Some(ModuleHunkAttribution {
        changed_exports,
        module_eval_changed,
    })
}

struct SideAttribution {
    changed_exports: BTreeSet<String>,
    module_eval_changed: bool,
    runtime_import_specifiers: Vec<String>,
}

fn analyze_side_hunks(
    source: &str,
    path: &Path,
    changed_spots: &[ChangedSpot],
    pure_factories: &[String],
    include_type_only: bool,
) -> Option<SideAttribution> {
    let source_type = SourceType::from_path(path).ok()?;
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if parsed.panicked || !parsed.diagnostics.is_empty() {
        return None;
    }
    let semantic = SemanticBuilder::new()
        .with_build_nodes(true)
        .with_check_syntax_error(true)
        .build(&parsed.program);
    if !semantic.diagnostics.is_empty() {
        return None;
    }
    let runtime_import_specifiers = collect_runtime_import_specifiers(&parsed.program);
    if changed_spots.is_empty() {
        return Some(SideAttribution {
            changed_exports: BTreeSet::new(),
            module_eval_changed: false,
            runtime_import_specifiers,
        });
    }
    let ctx = PurityContext {
        semantic: &semantic.semantic,
        pure_factories,
    };
    let classified = classify_top_level_statements(&parsed.program, &ctx);
    let export_specifier_spans = collect_bare_export_spans(&parsed.program);
    let graph = build_intra_file_graph(
        &semantic.semantic,
        &classified.decl_spans,
        &export_specifier_spans,
    )?;
    let side = SideContext {
        graph,
        effectful_nodes: classified.effectful_nodes,
        exports_by_node: map_nodes_to_export_names(&parsed.module_record, &semantic.semantic),
        ownership_spans: statement_ownership_spans(&parsed.program, &classified.decl_spans),
        bound_imports: bound_import_ownership_spans(
            &parsed.program,
            &semantic.semantic,
            include_type_only,
        ),
        named_exports: named_export_ownership_spans(
            &parsed.program,
            &semantic.semantic,
            include_type_only,
        ),
        reexport_froms: reexport_from_ownership_spans(&parsed.program, include_type_only),
        export_all_spans: collect_export_all_spans(&parsed.program),
        shared_statements: shared_statement_spans(&parsed.program, &classified.decl_spans),
        inert_spans: inert_spans(&parsed.program),
    };
    let touched = attribute_spots_against_side(source, changed_spots, &side)?;
    Some(SideAttribution {
        changed_exports: touched.changed_exports,
        module_eval_changed: touched.module_eval_changed,
        runtime_import_specifiers,
    })
}
