//! Sound intra-file def-use projection for ES/TS modules.
//!
//! When every top-level statement in a module is side-effect-free (imports, exports, functions,
//! classes, type declarations, or pure variable initializers), Oxc's resolved reference table
//! proves which own exports transitively depend on each imported symbol. Any top-level side
//! effect or unanalyzable construct leaves `export_deps = None`, falling back conservatively to
//! propagating every own export of the module.

use crate::facts::{JsImportFact, JsImportKind};
use crate::intra_file_purity::{DeclNode, PurityContext, find_root_symbol};
use crate::spans::span_is_contained_by;
use crate::top_level_classification::classify_top_level_statements;
use oxc_ast::ast::{Program, Statement};
use oxc_semantic::Semantic;
use oxc_span::{GetSpan, Span};
use oxc_syntax::module_record::{
    ExportExportName, ExportImportName, ImportImportName, ModuleRecord,
};
use oxc_syntax::symbol::SymbolId;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub(crate) fn attach_intra_file_export_deps<'a>(
    program: &'a Program<'a>,
    module_record: &ModuleRecord<'_>,
    semantic: &'a Semantic<'a>,
    has_uncertainties: bool,
    imports: &mut [JsImportFact],
) {
    attach_indirect_reexport_deps(module_record, imports);
    if has_uncertainties {
        return;
    }
    let Some(decl_spans) = collect_pure_top_level_decls(program, semantic, &[]) else {
        return;
    };
    let export_specifier_spans = collect_bare_export_spans(program);
    let Some(graph) = build_intra_file_graph(semantic, &decl_spans, &export_specifier_spans) else {
        return;
    };
    let exports_by_node = map_nodes_to_export_names(module_record, semantic);

    for import in imports.iter_mut() {
        if import.kind != JsImportKind::StaticImport || import.namespace_import {
            continue;
        }
        let mut deps = BTreeMap::<String, BTreeSet<String>>::new();
        for requested in &import.requested_symbols {
            let seeds = matching_import_symbols(module_record, semantic, import, requested);
            if seeds.is_empty() {
                deps.clear();
                break;
            }
            let reached = bfs_affected_exports(&graph, &exports_by_node, &seeds);
            deps.insert(requested.clone(), reached);
        }
        if !import.requested_symbols.is_empty() && deps.len() == import.requested_symbols.len() {
            import.export_deps = Some(deps);
        }
    }
}

/// Direct named re-exports (`export { a as b } from "./x"`) map imported name `a` -> own export `b`.
fn attach_indirect_reexport_deps(module_record: &ModuleRecord<'_>, imports: &mut [JsImportFact]) {
    for import in imports.iter_mut() {
        if import.kind != JsImportKind::ExportFrom || import.reexport_all || import.namespace_import
        {
            continue;
        }
        let mut deps = BTreeMap::<String, BTreeSet<String>>::new();
        for entry in &module_record.indirect_export_entries {
            let Some(module_request) = &entry.module_request else {
                continue;
            };
            if (!import.type_only && entry.is_type)
                || module_request.name != import.specifier
                || entry.statement_span.start > import.span.start
                || import.span.end > entry.statement_span.end
            {
                continue;
            }
            if let (ExportImportName::Name(imp), ExportExportName::Name(exp)) =
                (&entry.import_name, &entry.export_name)
            {
                deps.entry(imp.name.to_string())
                    .or_default()
                    .insert(exp.name.to_string());
            }
        }
        if !deps.is_empty() && deps.len() == import.requested_symbols.len() {
            import.export_deps = Some(deps);
        }
    }
}

/// Declaration ownership for a module whose every own statement is side-effect-free, or `None`.
/// Bare `import "./x"` lines are tolerated here: their effects belong to the imported module, and
/// callers that care check them with `has_bare_side_effect_import`.
pub(crate) fn collect_pure_top_level_decls<'a>(
    program: &'a Program<'a>,
    semantic: &'a Semantic<'a>,
    pure_factories: &'a [String],
) -> Option<Vec<(Span, DeclNode)>> {
    let ctx = PurityContext {
        semantic,
        pure_factories,
    };
    let classified = classify_top_level_statements(program, &ctx);
    classified
        .effectful_nodes
        .iter()
        .all(|node| {
            matches!(node, DeclNode::EffectfulStmt(index)
                if matches!(program.body.get(*index), Some(Statement::ImportDeclaration(_))))
        })
        .then_some(classified.decl_spans)
}

pub(crate) fn collect_bare_export_spans(program: &Program<'_>) -> Vec<Span> {
    program
        .body
        .iter()
        .filter_map(|stmt| match stmt {
            Statement::ExportNamedDeclaration(export) => Some(export.span),
            _ => None,
        })
        .collect()
}

pub(crate) fn build_intra_file_graph(
    semantic: &Semantic<'_>,
    decl_spans: &[(Span, DeclNode)],
    export_specifier_spans: &[Span],
) -> Option<BTreeMap<DeclNode, BTreeSet<DeclNode>>> {
    let scoping = semantic.scoping();
    let nodes = semantic.nodes();
    let root_scope = scoping.root_scope_id();
    let mut graph = BTreeMap::<DeclNode, BTreeSet<DeclNode>>::new();

    for sym in scoping.symbol_ids() {
        if scoping.symbol_scope_id(sym) != root_scope {
            continue;
        }
        let from = DeclNode::Symbol(sym);
        for reference in scoping.get_resolved_references(sym) {
            let ref_span = nodes.get_node(reference.node_id()).span();
            if let Some((_, owner)) = decl_spans
                .iter()
                .find(|(span, _)| span.start <= ref_span.start && ref_span.end <= span.end)
            {
                if *owner != from {
                    graph.entry(from).or_default().insert(*owner);
                }
            } else if !export_specifier_spans
                .iter()
                .any(|span| span.start <= ref_span.start && ref_span.end <= span.end)
            {
                return None;
            }
        }
    }
    Some(graph)
}

pub(crate) fn map_nodes_to_export_names(
    module_record: &ModuleRecord<'_>,
    semantic: &Semantic<'_>,
) -> BTreeMap<DeclNode, BTreeSet<String>> {
    let mut map = BTreeMap::<DeclNode, BTreeSet<String>>::new();
    for entry in &module_record.local_export_entries {
        let Some(export_name) = export_name_str(&entry.export_name) else {
            continue;
        };
        if let Some(local_name) = entry.local_name.name() {
            if let Some(sym) = find_root_symbol_by_name(semantic, local_name.as_str()) {
                map.entry(DeclNode::Symbol(sym))
                    .or_default()
                    .insert(export_name);
            }
        } else if export_name == "default" {
            map.entry(DeclNode::DefaultExport)
                .or_default()
                .insert(export_name);
        }
    }
    map_forwarded_imports(module_record, semantic, &mut map);
    map
}

/// `import { a } from "./x"; export { a as b };` is an indirect entry with no local name, so the
/// import binding is found by the reference its export specifier holds. Without this, a change to
/// `a` would reach the forwarding module and stop there.
fn map_forwarded_imports(
    module_record: &ModuleRecord<'_>,
    semantic: &Semantic<'_>,
    map: &mut BTreeMap<DeclNode, BTreeSet<String>>,
) {
    if module_record.indirect_export_entries.is_empty() {
        return;
    }
    let scoping = semantic.scoping();
    for symbol in scoping.symbol_ids() {
        if !scoping.symbol_flags(symbol).is_import() {
            continue;
        }
        for reference in scoping.get_resolved_references(symbol) {
            let reference_span = semantic.nodes().get_node(reference.node_id()).span();
            for entry in &module_record.indirect_export_entries {
                if span_is_contained_by(reference_span, entry.span)
                    && let Some(export_name) = export_name_str(&entry.export_name)
                {
                    map.entry(DeclNode::Symbol(symbol))
                        .or_default()
                        .insert(export_name);
                }
            }
        }
    }
}

fn export_name_str(name: &ExportExportName<'_>) -> Option<String> {
    match name {
        ExportExportName::Name(n) => Some(n.name.to_string()),
        ExportExportName::Default(_) => Some("default".to_owned()),
        ExportExportName::Null => None,
    }
}

fn matching_import_symbols(
    module_record: &ModuleRecord<'_>,
    semantic: &Semantic<'_>,
    import: &JsImportFact,
    requested: &str,
) -> Vec<DeclNode> {
    let mut seeds = Vec::new();
    for entry in &module_record.import_entries {
        if entry.module_request.name != import.specifier
            || entry.statement_span.start > import.span.start
            || import.span.end > entry.statement_span.end
        {
            continue;
        }
        let matches = match &entry.import_name {
            ImportImportName::Name(n) => n.name.as_str() == requested,
            ImportImportName::Default(_) => requested == "default",
            ImportImportName::NamespaceObject => true,
        };
        if matches
            && let Some(sym) = find_root_symbol(
                semantic,
                entry.local_name.name.as_str(),
                entry.local_name.span,
            )
        {
            seeds.push(DeclNode::Symbol(sym));
        }
    }
    seeds
}

pub(crate) fn bfs_reachable_nodes(
    graph: &BTreeMap<DeclNode, BTreeSet<DeclNode>>,
    seeds: &[DeclNode],
) -> BTreeSet<DeclNode> {
    let mut seen = BTreeSet::new();
    let mut queue = VecDeque::new();
    for seed in seeds {
        if seen.insert(*seed) {
            queue.push_back(*seed);
        }
    }
    while let Some(node) = queue.pop_front() {
        if let Some(nexts) = graph.get(&node) {
            for next in nexts {
                if seen.insert(*next) {
                    queue.push_back(*next);
                }
            }
        }
    }
    seen
}

pub(crate) fn bfs_affected_exports(
    graph: &BTreeMap<DeclNode, BTreeSet<DeclNode>>,
    exports_by_node: &BTreeMap<DeclNode, BTreeSet<String>>,
    seeds: &[DeclNode],
) -> BTreeSet<String> {
    let mut affected = BTreeSet::new();
    for node in bfs_reachable_nodes(graph, seeds) {
        if let Some(names) = exports_by_node.get(&node) {
            affected.extend(names.iter().cloned());
        }
    }
    affected
}

pub(crate) fn find_root_symbol_by_name(semantic: &Semantic<'_>, name: &str) -> Option<SymbolId> {
    let scoping = semantic.scoping();
    let root_scope = scoping.root_scope_id();
    scoping.get_binding(root_scope, name.into())
}
