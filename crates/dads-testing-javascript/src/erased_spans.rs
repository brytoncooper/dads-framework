//! Identifies source spans that emit zero runtime JavaScript: comments, TypeScript-only
//! declarations and import/export specifiers, bodyless overload signatures, and inline type syntax
//! (annotations, type parameters and arguments, `as`/`satisfies`/`!` suffixes).
//!
//! An erased span alone does not prove a type-only edit: `import { X }` -> `import type { X }`
//! changes only erased bytes and still removes a runtime import. `runtime_skeleton` compares what
//! remains.

use crate::facts::JsSpan;
use crate::runtime_skeleton::{RuntimeStatement, runtime_statements};
use crate::spans::{copied_span, span_is_contained_by};
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_ast::ast::{
    Declaration, ExportDefaultDeclarationKind, ImportDeclarationSpecifier, Program, Statement,
};
use oxc_parser::Parser;
use oxc_semantic::{Semantic, SemanticBuilder};
use oxc_span::{GetSpan, SourceType, Span};
use std::path::Path;

/// One source file split into what TypeScript emit drops and what it keeps.
pub(crate) struct ErasedSource {
    pub(crate) comments: Vec<JsSpan>,
    /// Comments plus every span that emits no runtime JavaScript.
    pub(crate) erased: Vec<JsSpan>,
    /// The runtime statements that remain, in source order.
    pub(crate) statements: Vec<RuntimeStatement>,
    pub(crate) is_typescript: bool,
}

/// Splits a syntactically valid JS/TS file, or returns `None` when it does not parse cleanly.
pub(crate) fn erased_source(source: &str, path: &Path) -> Option<ErasedSource> {
    let source_type = SourceType::from_path(path).ok()?;
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if parsed.panicked || !parsed.diagnostics.is_empty() {
        return None;
    }
    let comments = parsed
        .program
        .comments
        .iter()
        .map(|comment| copied_span(comment.span))
        .collect::<Vec<_>>();
    if source_type.is_typescript_definition() {
        return Some(ErasedSource {
            comments,
            erased: vec![copied_span(parsed.program.span)],
            statements: Vec::new(),
            is_typescript: true,
        });
    }
    let semantic = SemanticBuilder::new()
        .with_build_nodes(true)
        .build(&parsed.program)
        .semantic;
    let mut erased = comments.clone();
    if source_type.is_typescript() {
        erased.extend(
            type_only_spans(source, &parsed.program, &semantic)
                .into_iter()
                .map(copied_span),
        );
    }
    let statements = runtime_statements(source, &parsed.program, &semantic, &erased);
    Some(ErasedSource {
        comments,
        erased,
        statements,
        is_typescript: source_type.is_typescript(),
    })
}

fn type_only_spans(source: &str, program: &Program<'_>, semantic: &Semantic<'_>) -> Vec<Span> {
    // With `emitDecoratorMetadata`, annotations and the aliases they name are serialized into
    // `design:type` calls, so a file that uses any decorator keeps both on the runtime channel.
    let has_decorators = semantic
        .nodes()
        .iter()
        .any(|node| matches!(node.kind(), AstKind::Decorator(_)));
    let mut spans = Vec::new();
    for statement in &program.body {
        collect_type_only_statement(source, statement, has_decorators, &mut spans);
    }
    if !has_decorators {
        collect_inline_type_syntax(semantic, &mut spans);
    }
    spans
}

fn collect_type_only_statement(
    source: &str,
    statement: &Statement<'_>,
    has_decorators: bool,
    out: &mut Vec<Span>,
) {
    let whole_statement = match statement {
        Statement::TSTypeAliasDeclaration(_) => !has_decorators,
        Statement::TSInterfaceDeclaration(_) => true,
        Statement::FunctionDeclaration(function) => function.body.is_none(),
        Statement::ExportDeclaration(export) => match &export.declaration {
            Declaration::TSTypeAliasDeclaration(_) => !has_decorators,
            Declaration::TSInterfaceDeclaration(_) => true,
            Declaration::FunctionDeclaration(function) => function.body.is_none(),
            _ => false,
        },
        Statement::ExportDefaultDeclaration(export) => matches!(
            &export.declaration,
            ExportDefaultDeclarationKind::TSInterfaceDeclaration(_)
        ),
        Statement::ExportNamedDeclaration(export) => {
            if !export.export_kind.is_type() {
                let specifiers = export
                    .specifiers
                    .iter()
                    .map(|specifier| (specifier.span, specifier.export_kind.is_type()));
                collect_type_specifiers(source, &specifiers.collect::<Vec<_>>(), out);
            }
            export.export_kind.is_type()
        }
        Statement::ExportFromDeclaration(export) => {
            if !export.export_kind.is_type() {
                let specifiers = export
                    .specifiers
                    .iter()
                    .map(|specifier| (specifier.span, specifier.export_kind.is_type()));
                collect_type_specifiers(source, &specifiers.collect::<Vec<_>>(), out);
            }
            export.export_kind.is_type()
        }
        Statement::ExportAllDeclaration(export) => export.export_kind.is_type(),
        Statement::ImportDeclaration(import) => {
            if !import.import_kind.is_type() {
                let specifiers = import.specifiers.iter().flatten().map(|specifier| {
                    let is_type = matches!(
                        specifier,
                        ImportDeclarationSpecifier::ImportSpecifier(named)
                            if named.import_kind.is_type()
                    );
                    (specifier.span(), is_type)
                });
                collect_type_specifiers(source, &specifiers.collect::<Vec<_>>(), out);
            }
            import.import_kind.is_type()
        }
        _ => false,
    };
    if whole_statement {
        out.push(statement.span());
    }
}

/// `import { a, type B }` erases `B` together with the comma that introduces it. The comma goes
/// with whichever neighbour leaves the remaining list spelled as if `B` had never been there: the
/// following comma when there is one, otherwise the preceding comma.
fn collect_type_specifiers(source: &str, specifiers: &[(Span, bool)], out: &mut Vec<Span>) {
    for (index, (span, is_type)) in specifiers.iter().enumerate() {
        if !is_type {
            continue;
        }
        let ends_the_values = specifiers[index + 1..].iter().all(|(_, is_type)| *is_type);
        let trailing_comma = specifiers
            .last()
            .and_then(|(last, _)| following_comma_end(source, last.end));
        let widened = if ends_the_values && trailing_comma.is_none() {
            let start = index
                .checked_sub(1)
                .and_then(|previous| specifiers.get(previous))
                .map_or(span.start, |(previous, _)| previous.end);
            Span::new(start, span.end)
        } else {
            Span::new(
                span.start,
                following_comma_end(source, span.end).unwrap_or(span.end),
            )
        };
        out.push(widened);
    }
}

fn following_comma_end(source: &str, offset: u32) -> Option<u32> {
    let rest = source.get(offset as usize..)?;
    let gap = rest.len() - rest.trim_start().len();
    rest.trim_start()
        .starts_with(',')
        .then(|| u32::try_from(gap + 1).ok().map(|length| offset + length))
        .flatten()
}

fn collect_inline_type_syntax(semantic: &Semantic<'_>, out: &mut Vec<Span>) {
    let nodes = semantic.nodes();
    // Types inside `declare module`, `declare global`, or a namespace can reach files that never
    // import this one. No export names that reach, so their edits keep the wider runtime route.
    let module_blocks = nodes
        .iter()
        .filter_map(|node| match node.kind() {
            AstKind::TSModuleBlock(block) => Some(block.span),
            _ => None,
        })
        .collect::<Vec<_>>();
    for node in nodes.iter() {
        let node_span = node.kind().span();
        if module_blocks
            .iter()
            .any(|block| span_is_contained_by(node_span, *block))
        {
            continue;
        }
        let span = match node.kind() {
            AstKind::TSTypeAnnotation(annotation) => {
                // `constructor(private x: T)` also declares and assigns a field. Keep any edit to
                // a parameter property on the runtime channel.
                if is_parameter_property(nodes.parent_kind(node.id())) {
                    continue;
                }
                annotation.span
            }
            AstKind::TSTypeParameterDeclaration(parameters) => parameters.span,
            AstKind::TSTypeParameterInstantiation(arguments) => arguments.span,
            AstKind::TSClassImplements(implements) => implements.span,
            AstKind::TSTypeAliasDeclaration(alias) => alias.span,
            AstKind::TSInterfaceDeclaration(interface) => interface.span,
            AstKind::TSAsExpression(expr) => Span::new(expr.expression.span().end, expr.span.end),
            AstKind::TSSatisfiesExpression(expr) => {
                Span::new(expr.expression.span().end, expr.span.end)
            }
            AstKind::TSNonNullExpression(expr) => {
                Span::new(expr.expression.span().end, expr.span.end)
            }
            AstKind::TSTypeAssertion(expr) => {
                Span::new(expr.span.start, expr.expression.span().start)
            }
            _ => continue,
        };
        out.push(span);
    }
}

fn is_parameter_property(kind: AstKind<'_>) -> bool {
    matches!(
        kind,
        AstKind::FormalParameter(parameter)
            if parameter.accessibility.is_some() || parameter.readonly || parameter.r#override
    )
}
