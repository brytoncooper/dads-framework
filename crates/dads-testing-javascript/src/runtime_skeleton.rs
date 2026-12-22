//! What is left of a module once its erased spans are removed, in a form two revisions can be
//! compared by. Equal skeletons mean the statements emit the same JavaScript: the remaining tokens
//! match and they still parse into the same tree. The tree matters because deleting a type can
//! change how its neighbours group (`x as T⏎(f)()` is two statements, `x⏎(f)()` is one call).

use crate::diff_hunks::ChangedSpot;
use crate::facts::JsSpan;
use crate::spans::copied_span;
use oxc_ast::AstKind;
use oxc_ast::ast::Program;
use oxc_ast::ast_kind::AstType;
use oxc_semantic::Semantic;
use oxc_span::{GetSpan, Span};

pub(crate) struct RuntimeStatement {
    span: Span,
    /// Every runtime node in visit order, with its depth among runtime nodes.
    shape: Vec<(AstType, u32)>,
    /// The statement's bytes without erased spans, comments, or insignificant whitespace.
    tokens: Vec<u8>,
}

impl RuntimeStatement {
    fn emits_the_same_as(&self, other: &Self) -> bool {
        self.shape == other.shape && self.tokens == other.tokens
    }

    pub(crate) fn js_span(&self) -> JsSpan {
        copied_span(self.span)
    }

    pub(crate) fn is_touched_by(&self, spot: ChangedSpot) -> bool {
        spot.touches(self.span.start as usize, self.span.end as usize)
    }
}

pub(crate) fn runtime_statements(
    source: &str,
    program: &Program<'_>,
    semantic: &Semantic<'_>,
    erased: &[JsSpan],
) -> Vec<RuntimeStatement> {
    let erased = MergedSpans::new(erased);
    let verbatim = MergedSpans::new(&verbatim_spans(semantic));
    let mut statements = program
        .body
        .iter()
        .map(GetSpan::span)
        .filter(|span| !erased.contains(*span))
        .map(|span| RuntimeStatement {
            span,
            shape: Vec::new(),
            tokens: runtime_tokens(source, span, &erased, &verbatim),
        })
        .collect::<Vec<_>>();
    let nodes = semantic.nodes();
    // Parents are visited before their children, so a node's parent depth is always recorded.
    let mut child_depths = Vec::<u32>::with_capacity(nodes.len());
    for node in nodes.iter() {
        let depth = child_depths
            .get(nodes.parent_id(node.id()).index())
            .copied()
            .unwrap_or(0);
        let span = node.kind().span();
        let is_runtime = !is_transparent_wrapper(node.kind())
            && !matches!(node.kind(), AstKind::Program(_))
            && !erased.contains(span);
        child_depths.push(if is_runtime { depth + 1 } else { depth });
        if !is_runtime {
            continue;
        }
        let owner = statements.partition_point(|statement| statement.span.start <= span.start);
        if let Some(statement) = owner
            .checked_sub(1)
            .and_then(|index| statements.get_mut(index))
            && span.end <= statement.span.end
        {
            statement.shape.push((node.kind().ty(), depth));
        }
    }
    statements
}

/// Type-level wrappers forward their operand, so adding or removing one keeps the emitted tree.
fn is_transparent_wrapper(kind: AstKind<'_>) -> bool {
    matches!(
        kind,
        AstKind::TSAsExpression(_)
            | AstKind::TSSatisfiesExpression(_)
            | AstKind::TSNonNullExpression(_)
            | AstKind::TSTypeAssertion(_)
            | AstKind::TSInstantiationExpression(_)
    )
}

/// Literals whose own whitespace is part of the value.
fn verbatim_spans(semantic: &Semantic<'_>) -> Vec<JsSpan> {
    semantic
        .nodes()
        .iter()
        .filter(|node| {
            matches!(
                node.kind(),
                AstKind::StringLiteral(_)
                    | AstKind::TemplateElement(_)
                    | AstKind::RegExpLiteral(_)
                    | AstKind::JSXText(_)
            )
        })
        .map(|node| copied_span(node.kind().span()))
        .collect()
}

/// Dropped bytes between two words leave one space, so `get x() {}` never reads as `getx() {}`.
fn runtime_tokens(
    source: &str,
    span: Span,
    erased: &MergedSpans,
    verbatim: &MergedSpans,
) -> Vec<u8> {
    let mut tokens = Vec::<u8>::new();
    let mut dropped_bytes = false;
    let statement_bytes = source
        .as_bytes()
        .iter()
        .enumerate()
        .take(span.end as usize)
        .skip(span.start as usize);
    for (offset, byte) in statement_bytes {
        let is_insignificant = byte.is_ascii_whitespace() && !verbatim.contains_offset(offset);
        if is_insignificant || erased.contains_offset(offset) {
            dropped_bytes = true;
            continue;
        }
        if dropped_bytes && is_word_byte(*byte) && tokens.last().copied().is_some_and(is_word_byte)
        {
            tokens.push(b' ');
        }
        dropped_bytes = false;
        tokens.push(*byte);
    }
    tokens
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$' | b'#' | b'\\') || !byte.is_ascii()
}

/// True when the statements one hunk touches sit at the same positions on both sides and emit the
/// same code.
pub(crate) fn touched_statements_match(
    (old, old_spot): (&[RuntimeStatement], ChangedSpot),
    (new, new_spot): (&[RuntimeStatement], ChangedSpot),
) -> bool {
    old.len() == new.len()
        && old.iter().zip(new).all(|(before, after)| {
            match (
                before.is_touched_by(old_spot),
                after.is_touched_by(new_spot),
            ) {
                (false, false) => true,
                (true, true) => before.emits_the_same_as(after),
                _ => false,
            }
        })
}

/// True when every statement no runtime hunk touched emits the same code on both sides. A `false`
/// answer means some hunk that looks erased changed what runs.
pub(crate) fn untouched_statements_match(
    (old, old_spots): (&[RuntimeStatement], &[ChangedSpot]),
    (new, new_spots): (&[RuntimeStatement], &[ChangedSpot]),
) -> bool {
    let mut old = untouched(old, old_spots);
    let mut new = untouched(new, new_spots);
    loop {
        match (old.next(), new.next()) {
            (None, None) => return true,
            (Some(before), Some(after)) if before.emits_the_same_as(after) => {}
            _ => return false,
        }
    }
}

fn untouched<'a>(
    statements: &'a [RuntimeStatement],
    spots: &'a [ChangedSpot],
) -> impl Iterator<Item = &'a RuntimeStatement> {
    statements
        .iter()
        .filter(|statement| !spots.iter().any(|spot| statement.is_touched_by(*spot)))
}

/// Overlapping and adjacent spans joined and sorted, so containment is one binary search.
struct MergedSpans(Vec<(u32, u32)>);

impl MergedSpans {
    fn new(spans: &[JsSpan]) -> Self {
        let mut sorted = spans
            .iter()
            .filter(|span| span.start < span.end)
            .map(|span| (span.start, span.end))
            .collect::<Vec<_>>();
        sorted.sort_unstable();
        let mut merged = Vec::<(u32, u32)>::with_capacity(sorted.len());
        for (start, end) in sorted {
            match merged.last_mut() {
                Some((_, last_end)) if start <= *last_end => *last_end = end.max(*last_end),
                _ => merged.push((start, end)),
            }
        }
        Self(merged)
    }

    fn enclosing_end(&self, start: u32) -> Option<u32> {
        let index = self.0.partition_point(|(from, _)| *from <= start);
        self.0.get(index.checked_sub(1)?).map(|(_, end)| *end)
    }

    fn contains(&self, span: Span) -> bool {
        self.enclosing_end(span.start)
            .is_some_and(|end| span.start < end && span.end <= end)
    }

    fn contains_offset(&self, offset: usize) -> bool {
        u32::try_from(offset)
            .ok()
            .and_then(|offset| self.enclosing_end(offset).map(|end| offset < end))
            .unwrap_or(false)
    }
}
