import { isSameDay } from "./format.js";

export type DateFilterMode = "single" | "window";

export type DateFilterPhase = "empty" | "pickingEnd" | "complete";

export type DateFilterBounds = {
  readonly from: Date | undefined;
  readonly to: Date | undefined;
};

export type DateFilterDraft = {
  readonly mode: DateFilterMode;
  readonly phase: DateFilterPhase;
  readonly from: Date | undefined;
  readonly to: Date | undefined;
};

export type DatePreviewRange = {
  readonly from: Date;
  readonly to: Date;
  readonly isPreview: boolean;
};

export function toStartOfDay(date: Date): Date {
  const start = new Date(date.getTime());
  start.setHours(0, 0, 0, 0);
  return start;
}

export function toEndOfDay(date: Date): Date {
  const end = new Date(date.getTime());
  end.setHours(23, 59, 59, 999);
  return end;
}

export function parseDateFilterEndpoint(raw: unknown): Date | undefined {
  if (typeof raw !== "string" && typeof raw !== "number") return undefined;
  const text = String(raw).trim();
  if (text === "") return undefined;
  const numeric = Number(text);
  const date = Number.isFinite(numeric) ? new Date(numeric) : new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function parseDateFilterBounds(raw: unknown): DateFilterBounds {
  if (!Array.isArray(raw)) {
    const single = parseDateFilterEndpoint(raw);
    return { from: single, to: single };
  }
  return {
    from: parseDateFilterEndpoint(raw[0]),
    to: parseDateFilterEndpoint(raw[1]),
  };
}

export function createDateFilterDraft(committed: DateFilterBounds, defaultMode: DateFilterMode): DateFilterDraft {
  if (committed.from === undefined && committed.to === undefined) {
    return {
      mode: defaultMode,
      phase: "empty",
      from: undefined,
      to: undefined,
    };
  }
  if (committed.from !== undefined && committed.to !== undefined && isSameDay(committed.from, committed.to)) {
    const day = toStartOfDay(committed.from);
    return { mode: "single", phase: "complete", from: day, to: day };
  }
  return {
    mode: "window",
    phase: "complete",
    from: committed.from === undefined ? undefined : toStartOfDay(committed.from),
    to: committed.to === undefined ? undefined : toStartOfDay(committed.to),
  };
}

export function pickDraftDate(draft: DateFilterDraft, clicked: Date): DateFilterDraft {
  const day = toStartOfDay(clicked);
  if (draft.mode === "single") {
    return { mode: "single", phase: "complete", from: day, to: day };
  }

  if (draft.phase === "pickingEnd" && draft.from !== undefined) {
    return { mode: "window", phase: "complete", ...orderDays(draft.from, day) };
  }

  return { mode: "window", phase: "pickingEnd", from: day, to: day };
}

export function switchDraftMode(draft: DateFilterDraft, nextMode: DateFilterMode): DateFilterDraft {
  if (draft.mode === nextMode) return draft;
  if (nextMode === "single") {
    const anchor = draft.from ?? draft.to;
    if (anchor === undefined) {
      return {
        mode: "single",
        phase: "empty",
        from: undefined,
        to: undefined,
      };
    }
    const day = toStartOfDay(anchor);
    return { mode: "single", phase: "complete", from: day, to: day };
  }

  if (draft.from !== undefined) {
    const day = toStartOfDay(draft.from);
    return { mode: "window", phase: "pickingEnd", from: day, to: day };
  }
  return { mode: "window", phase: "empty", from: undefined, to: undefined };
}

export function clearDateFilterDraft(mode: DateFilterMode): DateFilterDraft {
  return { mode, phase: "empty", from: undefined, to: undefined };
}

/**
 * The range the draft covers, reaching to the hovered day while the reader
 * picks a window's last day. Nothing until the draft has both ends.
 */
export function previewDateFilterRange(
  draft: DateFilterDraft,
  hovered: Date | undefined,
): DatePreviewRange | undefined {
  const { from, to } = draft;
  if (from === undefined || to === undefined) return undefined;
  if (draft.phase !== "pickingEnd" || hovered === undefined || isSameDay(from, hovered)) {
    return { from, to, isPreview: false };
  }
  return { ...orderDays(from, toStartOfDay(hovered)), isPreview: true };
}

function orderDays(first: Date, second: Date): { readonly from: Date; readonly to: Date } {
  return second.getTime() < first.getTime() ? { from: second, to: first } : { from: first, to: second };
}

/** Inclusive local calendar days between two dates, immune to DST hour shifts. */
export function countInclusiveCalendarDays(from: Date, to: Date): number {
  const fromUtc = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const toUtc = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.abs(Math.round((toUtc - fromUtc) / 86_400_000)) + 1;
}

export function toCommittedDateFilterValue(draft: DateFilterDraft): [string, string] | undefined {
  if (draft.from === undefined && draft.to === undefined) return undefined;
  const from = draft.from === undefined ? "" : String(toStartOfDay(draft.from).getTime());
  const to = draft.to === undefined ? "" : String(toEndOfDay(draft.to).getTime());
  return [from, to];
}
