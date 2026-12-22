//! Strict side-effect & load-throw checks for pure expressions:
//! - Fresh-literal-only `Object.freeze(...)` (rejecting in-place freezing of shared bindings)
//! - Primitive-only implicit coercions (`BinaryExpression`, `UnaryExpression`, `Symbol`)
//! - ECMAScript syntax validation for `new RegExp(pattern, flags)`
//! - `new Set`/`new Map` over statically known iterables
//! - Root-scope Temporal Dead Zone (TDZ) & unknown-global checks for top-level identifiers

use crate::intra_file_purity::{PurityContext, expr_is_pure, unwrap_transparent_expr};
use crate::static_values::{
    entry_iteration_is_pure, expr_is_primitive, is_global_named, is_object_method,
    is_pure_object_listing, iteration_is_pure, static_literal, static_string,
};
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::{
    Argument, BinaryExpression, BinaryOperator, CallExpression, Expression, IdentifierReference,
    NewExpression, UnaryExpression, UnaryOperator, VariableDeclarationKind,
};
use oxc_parser::{ParseOptions, Parser};
use oxc_semantic::Semantic;
use oxc_span::{GetSpan, SourceType};

const SAFE_UNSHADOWED_GLOBALS: &[&str] = &[
    "undefined",
    "NaN",
    "Infinity",
    "Object",
    "Array",
    "Map",
    "Set",
    "Symbol",
    "Math",
    "JSON",
    "Date",
    "RegExp",
    "Error",
    "TypeError",
    "RangeError",
    "Promise",
    "Number",
    "String",
    "Boolean",
    "BigInt",
    "globalThis",
    "Uint8Array",
    "URL",
];

pub(crate) fn is_unshadowed_global(semantic: &Semantic<'_>, name: &str) -> bool {
    let scoping = semantic.scoping();
    scoping
        .get_binding(scoping.root_scope_id(), name.into())
        .is_none()
}

/// Checks that reading `ident` at module load cannot throw a TDZ `ReferenceError` or an
/// undeclared-global `ReferenceError`.
pub(crate) fn identifier_is_tdz_safe(
    ident: &IdentifierReference<'_>,
    semantic: &Semantic<'_>,
) -> bool {
    let Some(ref_id) = ident.reference_id.get() else {
        return false;
    };
    let scoping = semantic.scoping();
    let Some(symbol_id) = scoping.get_reference(ref_id).symbol_id() else {
        return SAFE_UNSHADOWED_GLOBALS.contains(&ident.name.as_str());
    };
    if scoping.symbol_scope_id(symbol_id) != scoping.root_scope_id() {
        return true;
    }
    let nodes = semantic.nodes();
    let mut saw_decl = false;
    for decl_node_id in scoping.symbol_declarations(symbol_id) {
        saw_decl = true;
        let decl_node = nodes.get_node(decl_node_id);
        let is_hoisted = match decl_node.kind() {
            AstKind::Function(_)
            | AstKind::ImportSpecifier(_)
            | AstKind::ImportDefaultSpecifier(_)
            | AstKind::ImportNamespaceSpecifier(_)
            | AstKind::TSInterfaceDeclaration(_)
            | AstKind::TSTypeAliasDeclaration(_) => true,
            AstKind::VariableDeclarator(_) => matches!(
                nodes.parent_node(decl_node_id).kind(),
                AstKind::VariableDeclaration(v) if v.kind == VariableDeclarationKind::Var
            ),
            AstKind::Class(_) => false,
            _ => {
                // BindingIdentifier inside VariableDeclarator / Function / Class / Import
                let parent = nodes.parent_node(decl_node_id);
                match parent.kind() {
                    AstKind::Function(_)
                    | AstKind::ImportSpecifier(_)
                    | AstKind::ImportDefaultSpecifier(_)
                    | AstKind::ImportNamespaceSpecifier(_) => true,
                    AstKind::VariableDeclarator(_) => matches!(
                        nodes.parent_node(parent.id()).kind(),
                        AstKind::VariableDeclaration(v) if v.kind == VariableDeclarationKind::Var
                    ),
                    _ => false,
                }
            }
        };
        if !is_hoisted {
            let decl_span = decl_node.span();
            if decl_span.end > ident.span.start {
                return false;
            }
        }
    }
    saw_decl
}

pub(crate) fn unary_is_pure<'a>(unary: &'a UnaryExpression<'a>, ctx: &PurityContext<'a>) -> bool {
    match unary.operator {
        UnaryOperator::Delete => false,
        UnaryOperator::LogicalNot | UnaryOperator::Void => expr_is_pure(&unary.argument, ctx),
        UnaryOperator::Typeof => match unwrap_transparent_expr(&unary.argument) {
            Expression::Identifier(ident) => {
                // `typeof undeclared` never throws, but `typeof tdzConst` DOES throw ReferenceError.
                let Some(ref_id) = ident.reference_id.get() else {
                    return false;
                };
                if ctx
                    .semantic
                    .scoping()
                    .get_reference(ref_id)
                    .symbol_id()
                    .is_none()
                {
                    true
                } else {
                    identifier_is_tdz_safe(ident, ctx.semantic)
                }
            }
            other => expr_is_pure(other, ctx),
        },
        UnaryOperator::UnaryPlus | UnaryOperator::UnaryNegation | UnaryOperator::BitwiseNot => {
            expr_is_primitive(&unary.argument, ctx)
        }
    }
}

pub(crate) fn binary_is_pure<'a>(
    binary: &'a BinaryExpression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    match binary.operator {
        BinaryOperator::StrictEquality | BinaryOperator::StrictInequality => {
            expr_is_pure(&binary.left, ctx) && expr_is_pure(&binary.right, ctx)
        }
        BinaryOperator::In | BinaryOperator::Instanceof => false,
        _ => expr_is_primitive(&binary.left, ctx) && expr_is_primitive(&binary.right, ctx),
    }
}

/// Built-in calls that only allocate. `Symbol.for` is excluded: it writes the realm-wide registry.
pub(crate) fn is_pure_builtin_call<'a>(
    call: &'a CallExpression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    if is_global_named(&call.callee, "Symbol", ctx.semantic) {
        return match call.arguments.as_slice() {
            [] => true,
            [arg] => arg
                .as_expression()
                .is_some_and(|expr| expr_is_primitive(expr, ctx)),
            _ => false,
        };
    }
    if is_global_named(&call.callee, "RegExp", ctx.semantic) {
        return is_pure_regexp_args(&call.arguments, ctx);
    }
    if is_object_method(call, &["freeze"], ctx.semantic) {
        return match call.arguments.as_slice() {
            [] => true,
            [arg] => arg
                .as_expression()
                .is_some_and(|expr| expr_is_fresh_pure_value(expr, ctx)),
            _ => false,
        };
    }
    is_pure_object_listing(call, ctx)
}

/// True only for primitives and freshly allocated values that `Object.freeze` cannot mutate
/// observably on any pre-existing binding (`Object.freeze(sharedObj)` is rejected).
fn expr_is_fresh_pure_value<'a>(expr: &'a Expression<'a>, ctx: &PurityContext<'a>) -> bool {
    match unwrap_transparent_expr(expr) {
        Expression::CallExpression(call) => !call.optional && is_pure_builtin_call(call, ctx),
        Expression::NewExpression(new_expr) => is_pure_builtin_new(new_expr, ctx),
        Expression::BooleanLiteral(_)
        | Expression::NullLiteral(_)
        | Expression::NumericLiteral(_)
        | Expression::BigIntLiteral(_)
        | Expression::RegExpLiteral(_)
        | Expression::StringLiteral(_)
        | Expression::TemplateLiteral(_)
        | Expression::ArrowFunctionExpression(_)
        | Expression::FunctionExpression(_)
        | Expression::ObjectExpression(_)
        | Expression::ArrayExpression(_) => expr_is_pure(expr, ctx),
        _ => false,
    }
}

pub(crate) fn is_pure_builtin_new<'a>(
    new_expr: &'a NewExpression<'a>,
    ctx: &PurityContext<'a>,
) -> bool {
    let Expression::Identifier(callee) = unwrap_transparent_expr(&new_expr.callee) else {
        return false;
    };
    let name = callee.name.as_str();
    if !is_unshadowed_global(ctx.semantic, name) {
        return false;
    }
    match name {
        "RegExp" => is_pure_regexp_args(&new_expr.arguments, ctx),
        "Set" => is_pure_collection_args(&new_expr.arguments, ctx, iteration_is_pure),
        "Map" => is_pure_collection_args(&new_expr.arguments, ctx, entry_iteration_is_pure),
        "WeakMap" | "WeakSet" => new_expr.arguments.is_empty(),
        _ => false,
    }
}

fn is_pure_regexp_args<'a>(arguments: &'a [Argument<'a>], ctx: &PurityContext<'a>) -> bool {
    let (pattern, flags) = match arguments {
        [] => return true,
        [pattern] => (pattern, None),
        [pattern, flags] => (pattern, Some(flags)),
        _ => return false,
    };
    let flags = match flags {
        None => None,
        Some(flags) => match flags.as_expression().and_then(|e| static_string(e, ctx)) {
            Some(flags) if valid_regexp_flags(flags) => Some(flags),
            _ => return false,
        },
    };
    let Some(pattern) = pattern.as_expression() else {
        return false;
    };
    if let Some(Expression::RegExpLiteral(literal)) = static_literal(pattern, ctx) {
        // Overriding flags re-parses the pattern, and `u`/`v` reject patterns that were legal.
        return flags.is_none_or(|flags| {
            valid_regexp_pattern_and_flags(literal.regex.pattern.text.as_str(), flags)
        });
    }
    static_string(pattern, ctx)
        .is_some_and(|text| valid_regexp_pattern_and_flags(text, flags.unwrap_or("")))
}

fn valid_regexp_flags(flags: &str) -> bool {
    let mut seen: u8 = 0;
    let mut has_u = false;
    let mut has_v = false;
    for byte in flags.bytes() {
        let bit = match byte {
            b'd' => 1 << 0,
            b'g' => 1 << 1,
            b'i' => 1 << 2,
            b'm' => 1 << 3,
            b's' => 1 << 4,
            b'u' => {
                has_u = true;
                1 << 5
            }
            b'v' => {
                has_v = true;
                1 << 6
            }
            b'y' => 1 << 7,
            _ => return false,
        };
        if (seen & bit) != 0 {
            return false;
        }
        seen |= bit;
    }
    !(has_u && has_v)
}

fn valid_regexp_pattern_and_flags(pattern: &str, flags: &str) -> bool {
    if pattern
        .chars()
        .any(|c| matches!(c, '\r' | '\n' | '\u{2028}' | '\u{2029}'))
    {
        return false;
    }
    let body = if pattern.is_empty() {
        "(?:)".to_owned()
    } else {
        escape_unescaped_slashes(pattern)
    };
    let source = format!("/{body}/{flags};");
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, &source, SourceType::mjs())
        .with_options(ParseOptions {
            parse_regular_expression: true,
            ..ParseOptions::default()
        })
        .parse();
    !parsed.panicked && parsed.diagnostics.is_empty()
}

fn escape_unescaped_slashes(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut escaped = false;
    let mut in_char_class = false;
    for ch in pattern.chars() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            out.push(ch);
            escaped = true;
        } else if ch == '[' && !in_char_class {
            in_char_class = true;
            out.push(ch);
        } else if ch == ']' && in_char_class {
            in_char_class = false;
            out.push(ch);
        } else if ch == '/' && !in_char_class {
            out.push('\\');
            out.push('/');
        } else {
            out.push(ch);
        }
    }
    out
}

fn is_pure_collection_args<'a>(
    arguments: &'a [Argument<'a>],
    ctx: &PurityContext<'a>,
    source_is_pure: fn(&'a Expression<'a>, &PurityContext<'a>) -> bool,
) -> bool {
    match arguments {
        [] => true,
        [argument] => argument.as_expression().is_some_and(|source| {
            matches!(unwrap_transparent_expr(source), Expression::NullLiteral(_))
                || source_is_pure(source, ctx)
        }),
        _ => false,
    }
}
