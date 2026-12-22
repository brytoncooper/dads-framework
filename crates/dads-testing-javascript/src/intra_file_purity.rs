//! Purity checks for top-level expressions and classes used by
//! intra-file def-use analysis and load-time side-effect classification.

use crate::intra_file_purity_checks::{
    binary_is_pure, identifier_is_tdz_safe, is_pure_builtin_call, is_pure_builtin_new,
    unary_is_pure,
};
use crate::static_values::{
    computed_key_is_pure, expr_is_primitive, iteration_is_pure, object_spread_is_pure,
    static_member_is_pure,
};
use oxc_ast::ast::{
    Argument, ArrayExpressionElement, CallExpression, Class, ClassElement, Expression,
    ObjectPropertyKind,
};
use oxc_semantic::Semantic;
use oxc_span::{GetSpan, Span};
use oxc_syntax::symbol::SymbolId;

/// Built-in superclasses whose `prototype` is a plain data property.
const PURE_SUPERCLASS_GLOBALS: &[&str] =
    &["Error", "TypeError", "RangeError", "Array", "Map", "Set"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum DeclNode {
    Symbol(SymbolId),
    DefaultExport,
    EffectfulStmt(usize),
    TypeOnlyStmt(usize),
}

pub(crate) struct PurityContext<'a> {
    pub(crate) semantic: &'a Semantic<'a>,
    pub(crate) pure_factories: &'a [String],
}

pub(crate) fn find_root_symbol(
    semantic: &Semantic<'_>,
    name: &str,
    span: Span,
) -> Option<SymbolId> {
    let scoping = semantic.scoping();
    let root_scope = scoping.root_scope_id();
    scoping.symbol_ids().find(|sym| {
        scoping.symbol_scope_id(*sym) == root_scope
            && scoping.symbol_name(*sym) == name
            && (scoping.symbol_span(*sym) == span
                || scoping.symbol_declarations(*sym).any(|node_id| {
                    let node_span = semantic.nodes().get_node(node_id).span();
                    node_span == span
                        || (node_span.start <= span.start && span.end <= node_span.end)
                }))
    })
}

pub(crate) fn class_is_pure<'a>(class: &'a Class<'a>, ctx: &PurityContext<'a>) -> bool {
    if !class.decorators.is_empty()
        || class
            .heritage
            .as_ref()
            .is_some_and(|heritage| !superclass_is_pure(&heritage.expression, ctx))
    {
        return false;
    }
    let key_is_pure = |computed: bool, key| !computed || computed_key_is_pure(key, ctx);
    class.body.body.iter().all(|element| match element {
        ClassElement::StaticBlock(_) => false,
        ClassElement::PropertyDefinition(prop) => {
            prop.decorators.is_empty()
                && key_is_pure(prop.computed, &prop.key)
                && (!prop.r#static || prop.value.as_ref().is_none_or(|e| expr_is_pure(e, ctx)))
        }
        ClassElement::MethodDefinition(method) => {
            method.decorators.is_empty()
                && key_is_pure(method.computed, &method.key)
                && method
                    .value
                    .params
                    .items
                    .iter()
                    .all(|param| param.decorators.is_empty())
        }
        ClassElement::AccessorProperty(prop) => {
            prop.decorators.is_empty()
                && key_is_pure(prop.computed, &prop.key)
                && (!prop.r#static || prop.value.as_ref().is_none_or(|e| expr_is_pure(e, ctx)))
        }
        ClassElement::TSIndexSignature(_) => true,
    })
}

/// `extends` reads `superclass.prototype` at load. That runs no user code for a built-in error or
/// for a class declared earlier in the same module; any other superclass is unknown.
fn superclass_is_pure(superclass: &Expression<'_>, ctx: &PurityContext<'_>) -> bool {
    let Expression::Identifier(ident) = unwrap_transparent_expr(superclass) else {
        return false;
    };
    let scoping = ctx.semantic.scoping();
    match ident
        .reference_id
        .get()
        .and_then(|reference| scoping.get_reference(reference).symbol_id())
    {
        None => {
            PURE_SUPERCLASS_GLOBALS.contains(&ident.name.as_str())
                && identifier_is_tdz_safe(ident, ctx.semantic)
        }
        Some(symbol) => {
            scoping.symbol_flags(symbol).is_class() && identifier_is_tdz_safe(ident, ctx.semantic)
        }
    }
}

pub(crate) fn expr_is_pure<'a>(expr: &'a Expression<'a>, ctx: &PurityContext<'a>) -> bool {
    match expr {
        Expression::ArrowFunctionExpression(_)
        | Expression::FunctionExpression(_)
        | Expression::BooleanLiteral(_)
        | Expression::NullLiteral(_)
        | Expression::NumericLiteral(_)
        | Expression::BigIntLiteral(_)
        | Expression::RegExpLiteral(_)
        | Expression::StringLiteral(_) => true,
        Expression::Identifier(ident) => identifier_is_tdz_safe(ident, ctx.semantic),
        Expression::ClassExpression(class) => class_is_pure(class, ctx),
        Expression::TemplateLiteral(_) => expr_is_primitive(expr, ctx),
        Expression::ArrayExpression(arr) => arr.elements.iter().all(|el| match el {
            ArrayExpressionElement::Elision(_) => true,
            ArrayExpressionElement::SpreadElement(spread) => {
                iteration_is_pure(&spread.argument, ctx)
            }
            other => other.as_expression().is_some_and(|e| expr_is_pure(e, ctx)),
        }),
        Expression::ObjectExpression(obj) => obj.properties.iter().all(|prop| match prop {
            ObjectPropertyKind::SpreadProperty(spread) => {
                object_spread_is_pure(&spread.argument, ctx)
            }
            ObjectPropertyKind::ObjectProperty(p) => {
                (!p.computed || computed_key_is_pure(&p.key, ctx)) && expr_is_pure(&p.value, ctx)
            }
        }),
        Expression::StaticMemberExpression(member) => static_member_is_pure(member, ctx),
        Expression::LogicalExpression(logical) => {
            expr_is_pure(&logical.left, ctx) && expr_is_pure(&logical.right, ctx)
        }
        Expression::ConditionalExpression(conditional) => {
            expr_is_pure(&conditional.test, ctx)
                && expr_is_pure(&conditional.consequent, ctx)
                && expr_is_pure(&conditional.alternate, ctx)
        }
        Expression::UnaryExpression(u) => unary_is_pure(u, ctx),
        Expression::BinaryExpression(b) => binary_is_pure(b, ctx),
        Expression::ParenthesizedExpression(p) => expr_is_pure(&p.expression, ctx),
        Expression::TSAsExpression(e) => expr_is_pure(&e.expression, ctx),
        Expression::TSSatisfiesExpression(e) => expr_is_pure(&e.expression, ctx),
        Expression::TSNonNullExpression(e) => expr_is_pure(&e.expression, ctx),
        Expression::TSTypeAssertion(e) => expr_is_pure(&e.expression, ctx),
        Expression::CallExpression(call) => {
            !call.optional
                && (is_pure_builtin_call(call, ctx)
                    || (arguments_are_pure(&call.arguments, ctx)
                        && ((call.pure && callee_is_pure_reference(&call.callee, ctx))
                            || call_matches_pure_factory(call, ctx))))
        }
        Expression::NewExpression(new_expr) => {
            is_pure_builtin_new(new_expr, ctx)
                || (arguments_are_pure(&new_expr.arguments, ctx)
                    && ((new_expr.pure && callee_is_pure_reference(&new_expr.callee, ctx))
                        || callee_matches_pure_factory(&new_expr.callee, ctx)))
        }
        _ => false,
    }
}

pub(crate) fn unwrap_transparent_expr<'a>(mut expr: &'a Expression<'a>) -> &'a Expression<'a> {
    loop {
        match expr {
            Expression::ParenthesizedExpression(p) => expr = &p.expression,
            Expression::TSAsExpression(e) => expr = &e.expression,
            Expression::TSSatisfiesExpression(e) => expr = &e.expression,
            Expression::TSNonNullExpression(e) => expr = &e.expression,
            Expression::TSTypeAssertion(e) => expr = &e.expression,
            _ => return expr,
        }
    }
}

fn arguments_are_pure<'a>(arguments: &'a [Argument<'a>], ctx: &PurityContext<'a>) -> bool {
    arguments.iter().all(|arg| match arg {
        Argument::SpreadElement(_) => false,
        other => other
            .as_expression()
            .is_some_and(|expr| expr_is_pure(expr, ctx)),
    })
}

fn callee_is_pure_reference<'a>(callee: &'a Expression<'a>, ctx: &PurityContext<'a>) -> bool {
    match unwrap_transparent_expr(callee) {
        Expression::Identifier(_) => true,
        Expression::StaticMemberExpression(member) => {
            callee_is_pure_reference(&member.object, ctx) || expr_is_pure(&member.object, ctx)
        }
        Expression::CallExpression(inner) => expr_is_pure(callee, ctx) && !inner.optional,
        _ => false,
    }
}

fn callee_dotted_path(expr: &Expression<'_>) -> Option<String> {
    match unwrap_transparent_expr(expr) {
        Expression::Identifier(ident) => Some(ident.name.to_string()),
        Expression::StaticMemberExpression(member) => {
            let base = callee_dotted_path(&member.object)?;
            Some(format!("{base}.{}", member.property.name))
        }
        _ => None,
    }
}

fn callee_matches_pure_factory(callee: &Expression<'_>, ctx: &PurityContext<'_>) -> bool {
    let Some(path) = callee_dotted_path(callee) else {
        return false;
    };
    ctx.pure_factories.iter().any(|pattern| {
        if let Some(prefix) = pattern.strip_suffix(".*") {
            path.strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with('.'))
        } else {
            pattern == &path
        }
    })
}

fn call_matches_pure_factory<'a>(call: &'a CallExpression<'a>, ctx: &PurityContext<'a>) -> bool {
    if ctx.pure_factories.is_empty() {
        return false;
    }
    if callee_matches_pure_factory(&call.callee, ctx) {
        return true;
    }
    if let Expression::StaticMemberExpression(member) = unwrap_transparent_expr(&call.callee)
        && let Expression::CallExpression(inner_call) = unwrap_transparent_expr(&member.object)
    {
        return !inner_call.optional
            && arguments_are_pure(&inner_call.arguments, ctx)
            && call_matches_wildcard_pure_factory(inner_call, ctx);
    }
    false
}

fn call_matches_wildcard_pure_factory<'a>(
    call: &'a CallExpression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    if let Some(path) = callee_dotted_path(&call.callee)
        && ctx.pure_factories.iter().any(|pattern| {
            pattern.strip_suffix(".*").is_some_and(|prefix| {
                path.strip_prefix(prefix)
                    .is_some_and(|rest| rest.starts_with('.'))
            })
        })
    {
        return true;
    }
    if let Expression::StaticMemberExpression(member) = unwrap_transparent_expr(&call.callee)
        && let Expression::CallExpression(inner_call) = unwrap_transparent_expr(&member.object)
    {
        return !inner_call.optional
            && arguments_are_pure(&inner_call.arguments, ctx)
            && call_matches_wildcard_pure_factory(inner_call, ctx);
    }
    false
}
