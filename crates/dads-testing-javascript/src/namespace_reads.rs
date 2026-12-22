//! Which exports a module-namespace value is actually read for. A namespace narrows to named
//! exports only while every use is a statically named property read; the first use that could
//! observe another export (an escape, a computed key, a rest pattern, a write) yields `None`, and
//! the import keeps its conservative `ambiguous-cross-file-import` widening.

use oxc_ast::AstKind;
use oxc_ast::ast::{
    AssignmentOperator, AssignmentTarget, AssignmentTargetProperty, BindingPattern, ObjectPattern,
    UnaryOperator, VariableDeclarationKind,
};
use oxc_semantic::Semantic;
use oxc_span::{GetSpan, Span};
use oxc_syntax::node::NodeId;
use std::collections::BTreeSet;

/// If every runtime reference to the binding is a static read (`ns.foo`, `const { foo } = ns`),
/// returns the exact set of accessed member names so the import stays symbol-precise. Any escape
/// (passing `ns` as a value, spreading `{ ...ns }`, computed index `ns[k]`, or zero references)
/// returns `None` to keep the conservative namespace uncertainty.
pub(crate) fn tracked_namespace_members(
    semantic: &Semantic<'_>,
    local_name: &str,
    binding_span: Span,
) -> Option<BTreeSet<String>> {
    let scoping = semantic.scoping();
    let symbol_id = scoping.symbol_ids().find(|symbol_id| {
        scoping.symbol_name(*symbol_id) == local_name
            && scoping.symbol_span(*symbol_id) == binding_span
    })?;
    let mut members = BTreeSet::new();
    let mut saw_reference = false;
    for reference in scoping.get_resolved_references(symbol_id) {
        if !reference.is_read() || reference.is_write() {
            return None;
        }
        saw_reference = true;
        members.extend(names_read_from_value(semantic, reference.node_id())?);
    }
    saw_reference.then_some(members)
}

/// The exact export names a static-specifier `await import("./mod")` is read for:
/// - `const { foo, bar: baz } = await import("./mod")`
/// - `({ foo, bar: baz = 1 } = await import("./mod"));`
/// - `(await import("./mod")).foo`
/// - `const mod = await import("./mod")` when `mod` is never exported and never escapes
///
/// Every other form returns an empty set so the planner widens conservatively.
pub(crate) fn dynamic_import_requested_symbols(
    semantic: &Semantic<'_>,
    module_request_span: Span,
) -> BTreeSet<String> {
    awaited_import_names(semantic, module_request_span).unwrap_or_default()
}

fn awaited_import_names(
    semantic: &Semantic<'_>,
    module_request_span: Span,
) -> Option<BTreeSet<String>> {
    let nodes = semantic.nodes();
    let import_node = nodes.iter().find(|node| {
        matches!(
            node.kind(),
            AstKind::ImportExpression(expr) if expr.source.span() == module_request_span
        )
    })?;
    let awaited = outermost_transparent(semantic, import_node.id());
    let await_id = nodes.parent_id(awaited);
    if !matches!(nodes.kind(await_id), AstKind::AwaitExpression(_)) {
        return None;
    }
    let value = outermost_transparent(semantic, await_id);
    let declarator_id = nodes.parent_id(value);
    if let AstKind::VariableDeclarator(declarator) = nodes.kind(declarator_id)
        && let BindingPattern::BindingIdentifier(binding) = &declarator.id
    {
        return is_unexported_const(semantic, declarator_id)
            .then(|| tracked_namespace_members(semantic, binding.name.as_str(), binding.span))
            .flatten();
    }
    names_read_from_value(semantic, value)
}

/// `export const mod = await import(...)` hands the whole namespace to other modules without any
/// local reference to prove it, so only an unexported `const` can be tracked.
fn is_unexported_const(semantic: &Semantic<'_>, declarator_id: NodeId) -> bool {
    let nodes = semantic.nodes();
    let declaration_id = nodes.parent_id(declarator_id);
    matches!(
        nodes.kind(declaration_id),
        AstKind::VariableDeclaration(declaration)
            if declaration.kind == VariableDeclarationKind::Const
    ) && !matches!(
        nodes.parent_kind(declaration_id),
        AstKind::ExportDeclaration(_)
    )
}

/// Climbs out of parentheses and type-level wrappers, which forward their operand unchanged.
fn outermost_transparent(semantic: &Semantic<'_>, mut node_id: NodeId) -> NodeId {
    let nodes = semantic.nodes();
    while matches!(
        nodes.parent_kind(node_id),
        AstKind::ParenthesizedExpression(_)
            | AstKind::TSAsExpression(_)
            | AstKind::TSSatisfiesExpression(_)
            | AstKind::TSNonNullExpression(_)
            | AstKind::TSTypeAssertion(_)
    ) {
        node_id = nodes.parent_id(node_id);
    }
    node_id
}

/// The names read by the one expression that consumes the namespace value at `value_id`.
fn names_read_from_value(semantic: &Semantic<'_>, value_id: NodeId) -> Option<BTreeSet<String>> {
    let nodes = semantic.nodes();
    let value_id = outermost_transparent(semantic, value_id);
    let value_span = nodes.kind(value_id).span();
    let consumer_id = nodes.parent_id(value_id);
    match nodes.kind(consumer_id) {
        AstKind::StaticMemberExpression(member) if member.object.span() == value_span => {
            (!is_written_or_deleted(semantic, consumer_id))
                .then(|| BTreeSet::from([member.property.name.to_string()]))
        }
        AstKind::VariableDeclarator(declarator) => match &declarator.id {
            BindingPattern::ObjectPattern(pattern) => names_in_object_pattern(pattern),
            _ => None,
        },
        AstKind::AssignmentExpression(assignment)
            if assignment.operator == AssignmentOperator::Assign
                && assignment.right.span() == value_span
                && value_is_discarded(semantic, consumer_id) =>
        {
            names_in_assignment_target(&assignment.left)
        }
        _ => None,
    }
}

/// An assignment expression evaluates to its right-hand side, so `x = ({ foo } = ns)` and
/// `() => ({ foo } = ns)` leak the namespace. Only a bare statement drops it.
fn value_is_discarded(semantic: &Semantic<'_>, expression_id: NodeId) -> bool {
    let outermost = outermost_transparent(semantic, expression_id);
    matches!(
        semantic.nodes().parent_kind(outermost),
        AstKind::ExpressionStatement(_)
    )
}

fn names_in_object_pattern(pattern: &ObjectPattern<'_>) -> Option<BTreeSet<String>> {
    if pattern.rest.is_some() || pattern.properties.is_empty() {
        return None;
    }
    pattern
        .properties
        .iter()
        .map(|property| {
            if property.computed {
                return None;
            }
            property.key.static_name().map(|name| name.into_owned())
        })
        .collect()
}

fn names_in_assignment_target(target: &AssignmentTarget<'_>) -> Option<BTreeSet<String>> {
    let AssignmentTarget::ObjectAssignmentTarget(pattern) = target else {
        return None;
    };
    if pattern.rest.is_some() || pattern.properties.is_empty() {
        return None;
    }
    pattern
        .properties
        .iter()
        .map(|property| match property {
            AssignmentTargetProperty::AssignmentTargetPropertyIdentifier(shorthand) => {
                Some(shorthand.binding.name.to_string())
            }
            AssignmentTargetProperty::AssignmentTargetPropertyProperty(renamed) => {
                if renamed.computed {
                    return None;
                }
                renamed.name.static_name().map(|name| name.into_owned())
            }
        })
        .collect()
}

/// True when the member expression is an assignment, update, destructuring, or loop target, or is
/// deleted. Those mutate the object instead of only reading one export.
fn is_written_or_deleted(semantic: &Semantic<'_>, member_id: NodeId) -> bool {
    let nodes = semantic.nodes();
    let member_id = outermost_transparent(semantic, member_id);
    let member_span = nodes.kind(member_id).span();
    match nodes.parent_kind(member_id) {
        AstKind::AssignmentExpression(assignment) => assignment.left.span() == member_span,
        AstKind::AssignmentTargetWithDefault(target) => target.binding.span() == member_span,
        AstKind::AssignmentTargetPropertyProperty(property) => {
            property.binding.span() == member_span
        }
        AstKind::UnaryExpression(unary) => unary.operator == UnaryOperator::Delete,
        AstKind::ForInStatement(statement) => statement.left.span() == member_span,
        AstKind::ForOfStatement(statement) => statement.left.span() == member_span,
        AstKind::UpdateExpression(_)
        | AstKind::ArrayAssignmentTarget(_)
        | AstKind::AssignmentTargetRest(_) => true,
        _ => false,
    }
}
