//! Sorts the hunks of one changed module into comment-only, type-only, and runtime edits. A hunk
//! leaves the runtime channel only when both sides change erased bytes and nothing that remains
//! changes with them.

use crate::diff_hunks::{
    ByteRange, ChangedHunk, ChangedSpot, changed_content_byte_ranges, changed_spots,
    is_comment_only_range,
};
use crate::erased_spans::ErasedSource;
use crate::facts::JsSpan;
use crate::runtime_skeleton::{
    RuntimeStatement, touched_statements_match, untouched_statements_match,
};

pub(crate) struct ClassifiedDiffHunks {
    pub(crate) all_comment_only: bool,
    pub(crate) all_type_or_comment: bool,
    /// Some hunk changed type-level syntax, so the type channel needs its own attribution.
    pub(crate) has_type_hunks: bool,
    /// Erased-looking edits changed what the module emits, for example `import { X }` becoming
    /// `import type { X }`. No single hunk owns that, so module evaluation counts as changed.
    pub(crate) erasure_changed_runtime: bool,
    pub(crate) runtime_old: Vec<ChangedSpot>,
    pub(crate) runtime_new: Vec<ChangedSpot>,
    pub(crate) non_comment_old: Vec<ChangedSpot>,
    pub(crate) non_comment_new: Vec<ChangedSpot>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum HunkKind {
    Comment,
    Type,
    Runtime,
}

struct ClassifiedHunk {
    kind: HunkKind,
    old_spot: ChangedSpot,
    new_spot: ChangedSpot,
}

/// `baseline` is `None` for a module the comparison does not contain.
pub(crate) fn classify_diff_hunks(
    hunks: &[ChangedHunk],
    (baseline_source, baseline): (Option<&str>, Option<&ErasedSource>),
    (source, current): (&str, Option<&ErasedSource>),
) -> Option<ClassifiedDiffHunks> {
    let baseline_text = baseline_source.unwrap_or("");
    // Both sides must parse before an erased span means anything.
    let erasure = current
        .filter(|_| baseline_source.is_none() || baseline.is_some())
        .map(|current| Erasure { baseline, current });
    let mut classified = Vec::with_capacity(hunks.len());
    for hunk in hunks {
        let (old, new) = changed_content_byte_ranges(*hunk, baseline_text, source)?;
        let (old_spot, new_spot) = changed_spots(*hunk, (old, new), baseline_text, source);
        let kind = erasure.as_ref().map_or(HunkKind::Runtime, |erasure| {
            let kind = erasure.kind_of((old, baseline_text), (new, source));
            let only_types_differ = kind == HunkKind::Runtime
                && erasure
                    .only_types_differ((old, old_spot, baseline_text), (new, new_spot, source));
            if only_types_differ {
                HunkKind::Type
            } else {
                kind
            }
        });
        classified.push(ClassifiedHunk {
            kind,
            old_spot,
            new_spot,
        });
    }
    let has_type_hunks = classified.iter().any(|hunk| hunk.kind == HunkKind::Type);
    let mut erasure_changed_runtime = false;
    if let Some(erasure) = &erasure {
        erasure.demote_hunks_sharing_a_runtime_statement(&mut classified);
        // Runtime hunks answer for the statements they touch; only an edit about to leave the
        // runtime channel has to prove that nothing else moved with it.
        let claims_erasure = classified.iter().any(|hunk| hunk.kind != HunkKind::Runtime);
        if claims_erasure && !erasure.keeps_untouched_statements(&classified) {
            erasure_changed_runtime = true;
            for hunk in &mut classified {
                hunk.kind = HunkKind::Runtime;
            }
        }
    }
    let ranges = |keep: fn(HunkKind) -> bool| {
        classified
            .iter()
            .filter(|hunk| keep(hunk.kind))
            .map(|hunk| (hunk.old_spot, hunk.new_spot))
            .unzip::<_, _, Vec<_>, Vec<_>>()
    };
    let (runtime_old, runtime_new) = ranges(|kind| kind == HunkKind::Runtime);
    let (non_comment_old, non_comment_new) = ranges(|kind| kind != HunkKind::Comment);
    Some(ClassifiedDiffHunks {
        all_comment_only: erasure.is_some() && non_comment_new.is_empty(),
        all_type_or_comment: erasure.is_some() && runtime_new.is_empty(),
        has_type_hunks,
        erasure_changed_runtime,
        runtime_old,
        runtime_new,
        non_comment_old,
        non_comment_new,
    })
}

struct Erasure<'a> {
    baseline: Option<&'a ErasedSource>,
    current: &'a ErasedSource,
}

impl Erasure<'_> {
    fn kind_of(&self, old: (ByteRange, &str), new: (ByteRange, &str)) -> HunkKind {
        let covered = |spans: fn(&ErasedSource) -> &[JsSpan]| {
            let old_is_covered = self.baseline.map_or(old.0.is_empty(), |baseline| {
                is_comment_only_range(old.0, spans(baseline), old.1)
            });
            old_is_covered && is_comment_only_range(new.0, spans(self.current), new.1)
        };
        if covered(|side| &side.comments) {
            HunkKind::Comment
        } else if covered(|side| &side.erased) {
            HunkKind::Type
        } else {
            HunkKind::Runtime
        }
    }

    /// One hunk can span several annotations and the unchanged code between them, as in
    /// `f(a: A, b: B)` -> `f(a: C, b: D)`. It is still a type edit when it changes some type syntax
    /// and the statements it touches emit the same code.
    fn only_types_differ(
        &self,
        (old, old_spot, old_source): (ByteRange, ChangedSpot, &str),
        (new, new_spot, new_source): (ByteRange, ChangedSpot, &str),
    ) -> bool {
        let Some(baseline) = self.baseline else {
            return false;
        };
        let stays_in_statements = |side: &ErasedSource, range: ByteRange, source: &str| {
            let owned = side
                .statements
                .iter()
                .map(RuntimeStatement::js_span)
                .chain(side.erased.iter().cloned())
                .collect::<Vec<_>>();
            is_comment_only_range(range, &owned, source)
        };
        (touches_type_syntax(baseline, old_spot) || touches_type_syntax(self.current, new_spot))
            && stays_in_statements(baseline, old, old_source)
            && stays_in_statements(self.current, new, new_source)
            && touched_statements_match(
                (&baseline.statements, old_spot),
                (&self.current.statements, new_spot),
            )
    }

    fn baseline_statements(&self) -> &[RuntimeStatement] {
        self.baseline
            .map_or(&[], |baseline| baseline.statements.as_slice())
    }

    /// A type edit inside a statement that also changed at runtime cannot be compared on its own
    /// (`export { a, b }` -> `export { c, type b }` drops `b`), so it stays a runtime edit.
    fn demote_hunks_sharing_a_runtime_statement(&self, hunks: &mut [ClassifiedHunk]) {
        let (old_spots, new_spots) = runtime_spots(hunks);
        let shares = |statements: &[RuntimeStatement], runtime: &[ChangedSpot], spot| {
            statements.iter().any(|statement| {
                statement.is_touched_by(spot)
                    && runtime.iter().any(|other| statement.is_touched_by(*other))
            })
        };
        for hunk in hunks {
            if hunk.kind == HunkKind::Type
                && (shares(self.baseline_statements(), &old_spots, hunk.old_spot)
                    || shares(&self.current.statements, &new_spots, hunk.new_spot))
            {
                hunk.kind = HunkKind::Runtime;
            }
        }
    }

    fn keeps_untouched_statements(&self, hunks: &[ClassifiedHunk]) -> bool {
        let (old_spots, new_spots) = runtime_spots(hunks);
        untouched_statements_match(
            (self.baseline_statements(), &old_spots),
            (&self.current.statements, &new_spots),
        )
    }
}

fn touches_type_syntax(side: &ErasedSource, spot: ChangedSpot) -> bool {
    side.erased
        .iter()
        .filter(|span| !side.comments.contains(span))
        .any(|span| spot.touches(span.start as usize, span.end as usize))
}

fn runtime_spots(hunks: &[ClassifiedHunk]) -> (Vec<ChangedSpot>, Vec<ChangedSpot>) {
    hunks
        .iter()
        .filter(|hunk| hunk.kind == HunkKind::Runtime)
        .map(|hunk| (hunk.old_spot, hunk.new_spot))
        .unzip()
}
