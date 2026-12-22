import type * as React from "react";

import { cn } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { useScrollOverflow } from "../../hooks/use-scroll-overflow.js";
import { DataTableScrollCues } from "./data-table-scroll-cues.js";

/**
 * For header and body cells: the 1px inset-shadow divider on the last
 * left-pinned and first right-pinned column (`data-pinned-edge`), drawn only
 * while the frame around them hides columns past it. Uses `--tw-shadow` rather
 * than `border-r`/`border-l` so it moves with `position: sticky` cells under
 * `border-collapse: collapse` and composes with the header's `--tw-inset-shadow`.
 */
export const PINNED_EDGE_CLASS_NAME =
  "[[data-overflow-left]_&]:data-[pinned-edge=left]:shadow-[inset_-1px_0_0_var(--border)] [[data-overflow-right]_&]:data-[pinned-edge=right]:shadow-[inset_1px_0_0_var(--border)]";

/**
 * For the table's header section. The bottom rule is drawn by every header
 * cell, so an opaque pinned or sticky one never covers it.
 */
export function readTableHeaderClassName(fillsHeight: boolean): string {
  return cn("[&_tr]:border-b-0 [&_th]:inset-shadow-[0_-1px_0_var(--border)]", fillsHeight && "sticky top-0 z-30");
}

const VISIBLE_SCROLLBAR =
  "[scrollbar-color:color-mix(in_srgb,var(--muted-foreground)_55%,transparent)_transparent] [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-track]:border-t [&::-webkit-scrollbar-track]:border-border [&::-webkit-scrollbar-track]:bg-muted/30 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-2 [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-muted-foreground/45 [&::-webkit-scrollbar-thumb]:bg-clip-content hover:[&::-webkit-scrollbar-thumb]:bg-muted-foreground/75";

/** Inset so the frame's own border and rounded corners never clip it. */
const KEYBOARD_FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * The scrolling region around the desktop table: a scrollbar that stays
 * visible, arrow cues over the headers at each edge that hides columns, and,
 * while any are hidden, a place in the tab order as a named region so a
 * keyboard reader scrolls it with the arrow keys.
 *
 * It scrolls sideways only and leaves vertical scrolling to the page, unless
 * `fillsHeight` lets the rows scroll under the header inside a frame the page
 * has bounded.
 */
export function DataTableScrollFrame({
  scrollerRef,
  fillsHeight,
  children,
}: {
  readonly scrollerRef: React.RefObject<HTMLDivElement | null>;
  readonly fillsHeight: boolean;
  /** The table's sections: its header and body. */
  readonly children: React.ReactNode;
}) {
  const t = useDataTableCopy();
  const overflow = useScrollOverflow(scrollerRef);
  const region =
    overflow.left || overflow.right ? { role: "region", "aria-label": t("dataTable.scroll.region"), tabIndex: 0 } : {};

  return (
    <div data-slot="data-table-scroll-area" className={cn("relative", fillsHeight && "flex min-h-0 flex-col")}>
      <DataTableScrollCues scrollerRef={scrollerRef} overflow={overflow} />
      <div
        data-slot="table-frame"
        data-fills-height={fillsHeight ? "" : undefined}
        data-overflow-left={overflow.left ? "" : undefined}
        data-overflow-right={overflow.right ? "" : undefined}
        className={cn("relative w-full min-w-0", fillsHeight && "flex min-h-0 flex-col")}
      >
        <div
          {...region}
          ref={scrollerRef}
          data-slot="table-container"
          className={cn(
            "relative w-full",
            fillsHeight ? "isolate min-h-0 overflow-auto" : "overflow-x-auto",
            VISIBLE_SCROLLBAR,
            KEYBOARD_FOCUS_RING,
          )}
        >
          <table data-slot="table" className="w-full min-w-full caption-bottom text-sm">
            {children}
          </table>
        </div>
      </div>
    </div>
  );
}
