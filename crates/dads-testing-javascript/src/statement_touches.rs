//! Which declarations, exports, and import specifiers the changed bytes of one revision touch.
//!
//! Each statement form decides for itself which of its bytes belong to one binding and which belong
//! to all of them; anything no statement claims fails closed.

use crate::diff_hunks::{ByteRange, ChangedSpot};
use crate::intra_file_deps::bfs_reachable_nodes;
use crate::intra_file_purity::DeclNode;
use crate::module_statement_spans::{
    BoundImportSpan, NamedExportSpan, ReexportFromSpan, SharedStatementSpan, borders_a_line_break,
    range_covered_with, span_contains_range, span_overlaps, trim_whitespace_range,
};
use oxc_span::Span;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct SideContext {
    pub(crate) graph: BTreeMap<DeclNode, BTreeSet<DeclNode>>,
    pub(crate) effectful_nodes: BTreeSet<DeclNode>,
    pub(crate) exports_by_node: BTreeMap<DeclNode, BTreeSet<String>>,
    pub(crate) ownership_spans: Vec<(Span, DeclNode)>,
    pub(crate) bound_imports: Vec<BoundImportSpan>,
    pub(crate) named_exports: Vec<NamedExportSpan>,
    pub(crate) reexport_froms: Vec<ReexportFromSpan>,
    pub(crate) export_all_spans: Vec<Span>,
    pub(crate) shared_statements: Vec<SharedStatementSpan>,
    pub(crate) inert_spans: Vec<Span>,
}

pub(crate) struct TouchedModule {
    pub(crate) changed_exports: BTreeSet<String>,
    pub(crate) module_eval_changed: bool,
}

struct TouchAccumulator {
    seeds: Vec<DeclNode>,
    changed_exports: BTreeSet<String>,
    module_eval_changed: bool,
}

/// Exports and module evaluation reached from the changed spots of one revision. `None` when a spot
/// has no owner.
pub(crate) fn attribute_spots_against_side(
    source: &str,
    changed_spots: &[ChangedSpot],
    side: &SideContext,
) -> Option<TouchedModule> {
    let mut acc = TouchAccumulator {
        seeds: Vec::new(),
        changed_exports: BTreeSet::new(),
        module_eval_changed: false,
    };
    for spot in changed_spots {
        let ChangedSpot::Bytes(range) = spot else {
            // The other side of the hunk owns the bytes, but only this side can say what is left:
            // `const a = () => f()` losing `() => ` turns a pure initializer into a load-time call.
            let touched = side
                .ownership_spans
                .iter()
                .filter(|(span, _)| spot.touches(span.start as usize, span.end as usize));
            acc.seeds.extend(touched.map(|(_, node)| *node));
            continue;
        };
        let Some(trimmed) = trim_whitespace_range(source, *range) else {
            attribute_internal_whitespace(source, *range, side, &mut acc)?;
            continue;
        };
        attribute_trimmed_range(source, trimmed, side, &mut acc)?;
    }
    for node in bfs_reachable_nodes(&side.graph, &acc.seeds) {
        if side.effectful_nodes.contains(&node) {
            acc.module_eval_changed = true;
        }
        if let Some(names) = side.exports_by_node.get(&node) {
            acc.changed_exports.extend(names.iter().cloned());
        }
    }
    Some(TouchedModule {
        changed_exports: acc.changed_exports,
        module_eval_changed: acc.module_eval_changed,
    })
}

fn attribute_trimmed_range(
    source: &str,
    trimmed: ByteRange,
    side: &SideContext,
    acc: &mut TouchAccumulator,
) -> Option<()> {
    if side
        .export_all_spans
        .iter()
        .any(|span| span_overlaps(*span, trimmed))
    {
        return None;
    }
    let mut covering_spans = Vec::new();
    for (span, node) in &side.ownership_spans {
        if span_overlaps(*span, trimmed) {
            covering_spans.push(*span);
            acc.seeds.push(*node);
        }
    }
    for shared in &side.shared_statements {
        if span_overlaps(shared.statement_span, trimmed) {
            covering_spans.push(shared.statement_span);
            attribute_shared_statement_touch(source, shared, trimmed, acc);
        }
    }
    for imp in &side.bound_imports {
        if span_overlaps(imp.statement_span, trimmed) {
            covering_spans.push(imp.statement_span);
            attribute_bound_import_touch(source, imp, trimmed, side, acc)?;
        }
    }
    for exp in &side.named_exports {
        if span_overlaps(exp.statement_span, trimmed) {
            covering_spans.push(exp.statement_span);
            attribute_named_export_touch(source, exp, trimmed, acc)?;
        }
    }
    for reexp in &side.reexport_froms {
        if span_overlaps(reexp.statement_span, trimmed) {
            covering_spans.push(reexp.statement_span);
            attribute_reexport_from_touch(source, reexp, trimmed, acc);
        }
    }
    for span in &side.inert_spans {
        if span_overlaps(*span, trimmed) {
            covering_spans.push(*span);
        }
    }
    if covering_spans.is_empty() || !range_covered_with(source, trimmed, &covering_spans, false) {
        return None;
    }
    Some(())
}

/// Whitespace inside a statement belongs to it. Between statements it is inert as long as another
/// line break still separates them; the last break can be all that keeps two tokens apart.
fn attribute_internal_whitespace(
    source: &str,
    range: ByteRange,
    side: &SideContext,
    acc: &mut TouchAccumulator,
) -> Option<()> {
    if side
        .export_all_spans
        .iter()
        .any(|span| span_contains_range(*span, range))
    {
        return None;
    }
    let mut is_inside_a_statement = false;
    for (span, node) in &side.ownership_spans {
        if span_contains_range(*span, range) {
            is_inside_a_statement = true;
            acc.seeds.push(*node);
        }
    }
    for imp in &side.bound_imports {
        if !imp.is_type_only && span_contains_range(imp.statement_span, range) {
            is_inside_a_statement = true;
            if !imp.all_resolved {
                return None;
            }
            acc.seeds
                .extend(imp.specifiers.iter().map(|(_, node)| *node));
        }
    }
    for exp in &side.named_exports {
        if !exp.is_type_only && span_contains_range(exp.statement_span, range) {
            is_inside_a_statement = true;
            if !exp.all_resolved {
                return None;
            }
            for (_, name, node) in &exp.specifiers {
                acc.changed_exports.insert(name.clone());
                acc.seeds.push(*node);
            }
        }
    }
    for reexp in &side.reexport_froms {
        if !reexp.is_type_only && span_contains_range(reexp.statement_span, range) {
            is_inside_a_statement = true;
            for (_, name) in &reexp.specifiers {
                acc.changed_exports.insert(name.clone());
            }
            if span_contains_range(reexp.source_span, range) {
                acc.module_eval_changed = true;
            }
        }
    }
    (is_inside_a_statement || borders_a_line_break(source, range)).then_some(())
}

/// Bytes outside every declarator (`const`, `export`, `;`) belong to all of them; the commas
/// between declarators belong to none.
fn attribute_shared_statement_touch(
    source: &str,
    shared: &SharedStatementSpan,
    trimmed: ByteRange,
    acc: &mut TouchAccumulator,
) {
    let within_statement = ByteRange {
        start: trimmed.start.max(shared.statement_span.start as usize),
        end: trimmed.end.min(shared.statement_span.end as usize),
    };
    let declarator_spans = shared
        .declarators
        .iter()
        .map(|(span, _)| *span)
        .collect::<Vec<_>>();
    if !range_covered_with(source, within_statement, &declarator_spans, true) {
        acc.seeds
            .extend(shared.declarators.iter().map(|(_, node)| *node));
    }
}

fn attribute_bound_import_touch(
    source: &str,
    imp: &BoundImportSpan,
    trimmed: ByteRange,
    side: &SideContext,
    acc: &mut TouchAccumulator,
) -> Option<()> {
    if imp.is_type_only {
        return Some(());
    }
    if !imp.all_resolved {
        return None;
    }
    let all_spec_spans = imp
        .specifiers
        .iter()
        .map(|(span, _)| *span)
        .chain(imp.type_specifier_spans.iter().copied())
        .collect::<Vec<_>>();
    let specifier_only = !span_overlaps(imp.source_span, trimmed)
        && !all_spec_spans.is_empty()
        && range_covered_with(source, trimmed, &all_spec_spans, true);
    if !specifier_only {
        acc.module_eval_changed = true;
        acc.seeds
            .extend(imp.specifiers.iter().map(|(_, node)| *node));
        return Some(());
    }
    for (spec_span, node) in &imp.specifiers {
        if !span_overlaps(*spec_span, trimmed) {
            continue;
        }
        let reached = bfs_reachable_nodes(&side.graph, &[*node]);
        let mut binding_exports = BTreeSet::new();
        for reached_node in &reached {
            if side.effectful_nodes.contains(reached_node) {
                acc.module_eval_changed = true;
            }
            if let Some(names) = side.exports_by_node.get(reached_node) {
                binding_exports.extend(names.iter().cloned());
            }
        }
        if binding_exports.is_empty() {
            acc.module_eval_changed = true;
        }
        acc.changed_exports.extend(binding_exports);
    }
    Some(())
}

fn attribute_named_export_touch(
    source: &str,
    exp: &NamedExportSpan,
    trimmed: ByteRange,
    acc: &mut TouchAccumulator,
) -> Option<()> {
    if exp.is_type_only {
        return Some(());
    }
    if !exp.all_resolved {
        return None;
    }
    let all_spec_spans = exp
        .specifiers
        .iter()
        .map(|(span, _, _)| *span)
        .chain(exp.type_specifier_spans.iter().copied())
        .collect::<Vec<_>>();
    let specifier_only = range_covered_with(source, trimmed, &all_spec_spans, true);
    for (spec_span, name, node) in &exp.specifiers {
        if !specifier_only || span_overlaps(*spec_span, trimmed) {
            acc.changed_exports.insert(name.clone());
            acc.seeds.push(*node);
        }
    }
    Some(())
}

fn attribute_reexport_from_touch(
    source: &str,
    reexp: &ReexportFromSpan,
    trimmed: ByteRange,
    acc: &mut TouchAccumulator,
) {
    if reexp.is_type_only {
        return;
    }
    let all_spec_spans = reexp
        .specifiers
        .iter()
        .map(|(span, _)| *span)
        .chain(reexp.type_specifier_spans.iter().copied())
        .collect::<Vec<_>>();
    let specifier_only = !span_overlaps(reexp.source_span, trimmed)
        && range_covered_with(source, trimmed, &all_spec_spans, true);
    if !specifier_only && span_overlaps(reexp.source_span, trimmed) {
        acc.module_eval_changed = true;
    }
    for (spec_span, name) in &reexp.specifiers {
        if !specifier_only || span_overlaps(*spec_span, trimmed) {
            acc.changed_exports.insert(name.clone());
        }
    }
}
