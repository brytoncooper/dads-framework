//! What a load-time expression is statically known to be, read only from literals and from
//! module-level `const` bindings initialized before the read. Purity checks use these answers to
//! prove that an implicit coercion, iteration, or property copy cannot run user code or throw.
//! Everything else (imports, `let`, call results, member values) stays unknown.

use crate::intra_file_purity::{PurityContext, expr_is_pure, unwrap_transparent_expr};
use crate::intra_file_purity_checks::{
    identifier_is_tdz_safe, is_pure_builtin_call, is_pure_builtin_new, is_unshadowed_global,
};
use oxc_ast::AstKind;
use oxc_ast::ast::{
    ArrayExpressionElement, BinaryOperator, CallExpression, Expression, IdentifierReference,
    ObjectExpression, ObjectPropertyKind, PropertyKey, PropertyKind, StaticMemberExpression,
    UnaryOperator, VariableDeclarationKind,
};
use oxc_semantic::Semantic;
use oxc_syntax::symbol::SymbolFlags;

/// Unshadowed globals whose data properties are plain values, so reading one runs no user code.
const GLOBALS_WITH_PLAIN_MEMBERS: &[&str] = &["Math", "Number", "Symbol"];

/// The initializer a root-scope `const` identifier is bound to, when that initializer has already
/// run at the point of the read.
fn const_initializer<'a>(
    ident: &IdentifierReference<'_>,
    semantic: &'a Semantic<'a>,
) -> Option<&'a Expression<'a>> {
    let scoping = semantic.scoping();
    let symbol_id = scoping
        .get_reference(ident.reference_id.get()?)
        .symbol_id()?;
    if scoping.symbol_scope_id(symbol_id) != scoping.root_scope_id()
        || !identifier_is_tdz_safe(ident, semantic)
    {
        return None;
    }
    let mut declarations = scoping.symbol_declarations(symbol_id);
    let declaration = declarations.next()?;
    if declarations.next().is_some() {
        return None;
    }
    let nodes = semantic.nodes();
    let (declarator, declarator_id) = std::iter::once(declaration)
        .chain(nodes.ancestor_ids(declaration))
        .take(2)
        .find_map(|node_id| match nodes.kind(node_id) {
            AstKind::VariableDeclarator(declarator) => Some((declarator, node_id)),
            _ => None,
        })?;
    let is_plain_const = declarator.id.is_binding_identifier()
        && matches!(
            nodes.parent_kind(declarator_id),
            AstKind::VariableDeclaration(statement)
                if statement.kind == VariableDeclarationKind::Const
        );
    is_plain_const.then_some(declarator.init.as_ref()).flatten()
}

/// Follows `const` aliases and `Object.freeze(...)` to the expression that built the value.
pub(crate) fn static_literal<'a>(
    expr: &'a Expression<'a>,
    ctx: &PurityContext<'a>,
) -> Option<&'a Expression<'a>> {
    match unwrap_transparent_expr(expr) {
        Expression::Identifier(ident) => {
            static_literal(const_initializer(ident, ctx.semantic)?, ctx)
        }
        Expression::CallExpression(call) if is_object_method(call, &["freeze"], ctx.semantic) => {
            static_literal(call.arguments.first()?.as_expression()?, ctx)
        }
        other => Some(other),
    }
}

/// True only for values that are primitives other than `BigInt` and `Symbol`: coercing one cannot
/// call `[Symbol.toPrimitive]`, `valueOf`, or `toString`, and mixing two cannot throw.
pub(crate) fn expr_is_primitive<'a>(expr: &'a Expression<'a>, ctx: &PurityContext<'a>) -> bool {
    match unwrap_transparent_expr(expr) {
        Expression::BooleanLiteral(_)
        | Expression::NullLiteral(_)
        | Expression::NumericLiteral(_)
        | Expression::StringLiteral(_) => true,
        Expression::TemplateLiteral(tpl) => {
            tpl.expressions.iter().all(|e| expr_is_primitive(e, ctx))
        }
        Expression::Identifier(ident) => {
            (matches!(ident.name.as_str(), "undefined" | "NaN" | "Infinity")
                && is_unshadowed_global(ctx.semantic, ident.name.as_str()))
                || symbol_flags(ident, ctx.semantic).is_some_and(|flags| flags.is_enum_member())
                || const_initializer(ident, ctx.semantic)
                    .is_some_and(|init| expr_is_primitive(init, ctx))
        }
        Expression::StaticMemberExpression(member) => {
            // Enum members are numbers or strings; `Math.PI`-style constants are numbers.
            let object = unwrap_transparent_expr(&member.object);
            static_member_is_pure(member, ctx)
                && (is_enum_object(object, ctx.semantic)
                    || (["Math", "Number"]
                        .iter()
                        .any(|name| is_global_named(object, name, ctx.semantic))
                        && is_constant_name(member.property.name.as_str())))
        }
        Expression::UnaryExpression(unary) => {
            !matches!(unary.operator, UnaryOperator::Delete)
                && expr_is_primitive(&unary.argument, ctx)
        }
        Expression::BinaryExpression(binary) => {
            !matches!(
                binary.operator,
                BinaryOperator::In | BinaryOperator::Instanceof
            ) && expr_is_primitive(&binary.left, ctx)
                && expr_is_primitive(&binary.right, ctx)
        }
        Expression::LogicalExpression(logical) => {
            expr_is_primitive(&logical.left, ctx) && expr_is_primitive(&logical.right, ctx)
        }
        Expression::ConditionalExpression(conditional) => {
            expr_is_pure(&conditional.test, ctx)
                && expr_is_primitive(&conditional.consequent, ctx)
                && expr_is_primitive(&conditional.alternate, ctx)
        }
        _ => false,
    }
}

/// The text of a string that is fully known here.
pub(crate) fn static_string<'a>(
    expr: &'a Expression<'a>,
    ctx: &PurityContext<'a>,
) -> Option<&'a str> {
    match static_literal(expr, ctx)? {
        Expression::StringLiteral(literal) => Some(literal.value.as_str()),
        Expression::TemplateLiteral(template) if template.expressions.is_empty() => template
            .quasis
            .first()?
            .value
            .cooked
            .as_ref()
            .map(|cooked| cooked.as_str()),
        _ => None,
    }
}

/// An object literal with no accessors: copying or reading its properties runs no user code.
fn static_plain_object<'a>(
    expr: &'a Expression<'a>,
    ctx: &PurityContext<'a>,
) -> Option<&'a ObjectExpression<'a>> {
    let Expression::ObjectExpression(object) = static_literal(expr, ctx)? else {
        return None;
    };
    object
        .properties
        .iter()
        .all(|property| match property {
            ObjectPropertyKind::ObjectProperty(property) => property.kind == PropertyKind::Init,
            ObjectPropertyKind::SpreadProperty(_) => true,
        })
        .then_some(&**object)
}

/// `{ ...source }` is pure when `source` is an accessor-free object literal.
pub(crate) fn object_spread_is_pure<'a>(
    source: &'a Expression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    expr_is_pure(source, ctx) && static_plain_object(source, ctx).is_some()
}

/// `[...source]`, `new Set(source)`: iteration stays inside a built-in iterator.
pub(crate) fn iteration_is_pure<'a>(source: &'a Expression<'a>, ctx: &PurityContext<'a>) -> bool {
    expr_is_pure(source, ctx)
        && static_literal(source, ctx).is_some_and(|literal| match literal {
            Expression::ArrayExpression(_)
            | Expression::StringLiteral(_)
            | Expression::TemplateLiteral(_) => true,
            Expression::NewExpression(new_expr) => {
                is_pure_builtin_new(new_expr, ctx) && is_new_of(new_expr, &["Set", "Map"])
            }
            Expression::CallExpression(call) => is_pure_object_listing(call, ctx),
            _ => false,
        })
}

/// `new Map(source)` additionally throws unless every element is an object, so each element must
/// be a known entry.
pub(crate) fn entry_iteration_is_pure<'a>(
    source: &'a Expression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    iteration_is_pure(source, ctx)
        && static_literal(source, ctx).is_some_and(|literal| match literal {
            Expression::ArrayExpression(array) => {
                array.elements.iter().all(|element| match element {
                    ArrayExpressionElement::Elision(_) => false,
                    ArrayExpressionElement::SpreadElement(spread) => {
                        entry_iteration_is_pure(&spread.argument, ctx)
                    }
                    other => other.as_expression().is_some_and(|entry| {
                        matches!(
                            static_literal(entry, ctx),
                            Some(Expression::ArrayExpression(_))
                        )
                    }),
                })
            }
            Expression::NewExpression(new_expr) => is_new_of(new_expr, &["Map"]),
            Expression::CallExpression(call) => is_object_method(call, &["entries"], ctx.semantic),
            _ => false,
        })
}

/// A computed key is pure when converting it to a property key cannot run user code: a primitive,
/// a well-known symbol such as `Symbol.iterator`, or a `const` bound to `Symbol(...)`.
pub(crate) fn computed_key_is_pure<'a>(key: &'a PropertyKey<'a>, ctx: &PurityContext<'a>) -> bool {
    key.as_expression().is_some_and(|expr| {
        expr_is_primitive(expr, ctx)
            || match static_literal(expr, ctx) {
                Some(Expression::StaticMemberExpression(member)) => {
                    is_global_named(&member.object, "Symbol", ctx.semantic)
                }
                Some(Expression::CallExpression(call)) => {
                    is_global_named(&call.callee, "Symbol", ctx.semantic)
                        && is_pure_builtin_call(call, ctx)
                }
                _ => false,
            }
    })
}

/// Reading a property is pure on a plain-valued global (`Math.PI`), on an accessor-free object
/// literal, and on an enum declared earlier in the module.
pub(crate) fn static_member_is_pure<'a>(
    member: &'a StaticMemberExpression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    if member.optional {
        return false;
    }
    let object = unwrap_transparent_expr(&member.object);
    if GLOBALS_WITH_PLAIN_MEMBERS
        .iter()
        .any(|name| is_global_named(object, name, ctx.semantic))
    {
        return true;
    }
    expr_is_pure(object, ctx)
        && (is_enum_object(object, ctx.semantic) || static_plain_object(object, ctx).is_some())
}

/// `PI`, `MAX_SAFE_INTEGER`: the built-in namespaces spell numeric constants in upper case.
fn is_constant_name(name: &str) -> bool {
    name.bytes()
        .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
}

fn symbol_flags(ident: &IdentifierReference<'_>, semantic: &Semantic<'_>) -> Option<SymbolFlags> {
    let scoping = semantic.scoping();
    let symbol = scoping
        .get_reference(ident.reference_id.get()?)
        .symbol_id()?;
    Some(scoping.symbol_flags(symbol))
}

fn is_enum_object(object: &Expression<'_>, semantic: &Semantic<'_>) -> bool {
    matches!(object, Expression::Identifier(ident)
        if symbol_flags(ident, semantic)
            .is_some_and(|flags| flags.is_enum() && !flags.is_ambient()))
}

pub(crate) fn is_global_named(expr: &Expression<'_>, name: &str, semantic: &Semantic<'_>) -> bool {
    matches!(
        unwrap_transparent_expr(expr),
        Expression::Identifier(ident) if ident.name == name && is_unshadowed_global(semantic, name)
    )
}

pub(crate) fn is_object_method(
    call: &CallExpression<'_>,
    methods: &[&str],
    semantic: &Semantic<'_>,
) -> bool {
    !call.optional
        && matches!(
            unwrap_transparent_expr(&call.callee),
            Expression::StaticMemberExpression(member)
                if !member.optional
                    && methods.contains(&member.property.name.as_str())
                    && is_global_named(&member.object, "Object", semantic)
        )
}

/// `Object.keys|values|entries(plainObject)` reads only data properties and returns a new array.
pub(crate) fn is_pure_object_listing<'a>(
    call: &'a CallExpression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    is_object_method(call, &["keys", "values", "entries"], ctx.semantic)
        && matches!(call.arguments.as_slice(), [argument] if argument
            .as_expression()
            .is_some_and(|expr| object_spread_is_pure(expr, ctx)))
}

fn is_new_of(new_expr: &oxc_ast::ast::NewExpression<'_>, names: &[&str]) -> bool {
    matches!(
        unwrap_transparent_expr(&new_expr.callee),
        Expression::Identifier(callee) if names.contains(&callee.name.as_str())
    )
}
