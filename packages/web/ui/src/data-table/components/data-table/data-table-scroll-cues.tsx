import { ChevronLeft, ChevronRight } from "lucide-react";
import type * as React from "react";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import type { DataTableOverflow } from "../../hooks/use-scroll-overflow.js";

/** How far one press moves the columns. */
const NUDGE_PX = 260;

/**
 * Small arrow buttons over the column headers, just inside the pinned
 * columns, each drawn only while columns lie past its edge. They are pointer
 * help and stay out of the tab order: a keyboard reader focuses the table's
 * scrolling region itself and scrolls it with the arrow keys.
 */
export function DataTableScrollCues({
  scrollerRef,
  overflow,
}: {
  readonly scrollerRef: React.RefObject<HTMLDivElement | null>;
  readonly overflow: DataTableOverflow;
}) {
  const t = useDataTableCopy();

  function nudge(delta: number): void {
    scrollerRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  }

  return (
    <>
      {overflow.left ? (
        <button
          type="button"
          data-slot="data-table-scroll-cue"
          data-side="left"
          tabIndex={-1}
          aria-label={t("dataTable.scroll.left")}
          onClick={() => {
            nudge(-NUDGE_PX);
          }}
          style={{ left: overflow.pinnedLeft + CUE_INSET_PX }}
          className={SCROLL_CUE_CLASS_NAME}
        >
          <ChevronLeft aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
      {overflow.right ? (
        <button
          type="button"
          data-slot="data-table-scroll-cue"
          data-side="right"
          tabIndex={-1}
          aria-label={t("dataTable.scroll.right")}
          onClick={() => {
            nudge(NUDGE_PX);
          }}
          style={{ right: overflow.pinnedRight + CUE_INSET_PX }}
          className={SCROLL_CUE_CLASS_NAME}
        >
          <ChevronRight aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </>
  );
}

/** Gap between a cue and the pinned column (or frame edge) beside it. */
const CUE_INSET_PX = 6;

/** Centred on the 40px header row, above its sticky and pinned cells. */
const SCROLL_CUE_CLASS_NAME =
  "absolute top-2 z-10 inline-flex size-6 items-center justify-center rounded-full border bg-card text-foreground shadow-sm hover:bg-accent";
