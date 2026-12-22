import * as React from "react";

import {
  clearDateFilterDraft,
  createDateFilterDraft,
  type DateFilterDraft,
  type DateFilterMode,
  parseDateFilterBounds,
  pickDraftDate,
  previewDateFilterRange,
  switchDraftMode,
} from "../lib/date-filter-draft.js";

/**
 * The dates a reader is picking in a date filter popover, before Apply. It
 * starts from the filter in force, and every pick drops the hovered preview
 * because the preview reached from the pick before it.
 */
export function useDateFilterDraft(committedValue: unknown, defaultMode: DateFilterMode) {
  const committed = React.useMemo(() => parseDateFilterBounds(committedValue), [committedValue]);
  const [draft, setDraft] = React.useState<DateFilterDraft>(() => createDateFilterDraft(committed, defaultMode));
  const [hovered, setHovered] = React.useState<Date | undefined>(undefined);
  const preview = React.useMemo(() => previewDateFilterRange(draft, hovered), [draft, hovered]);

  const change = (next: (current: DateFilterDraft) => DateFilterDraft) => {
    setDraft(next);
    setHovered(undefined);
  };

  return {
    committed,
    draft,
    preview,
    hover: (day: Date | undefined) => {
      setHovered(day !== undefined && draft.phase === "pickingEnd" ? day : undefined);
    },
    pick: (day: Date) => {
      change((current) => pickDraftDate(current, day));
    },
    switchMode: (mode: DateFilterMode) => {
      change((current) => switchDraftMode(current, mode));
    },
    clear: () => {
      change((current) => clearDateFilterDraft(current.mode));
    },
    restartFromEnd: () => {
      change(({ mode, from, ...rest }) =>
        from === undefined ? { mode, from, ...rest } : { mode, phase: "pickingEnd", from, to: from },
      );
    },
  };
}
