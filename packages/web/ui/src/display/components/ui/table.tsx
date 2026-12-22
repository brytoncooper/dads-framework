import * as React from "react";

import { cn } from "../../../elements/index.js";

import { useHiddenEdges, type ScrollerEdges } from "./use-hidden-edges.js";

/**
 * Paint pinned-column overflow dividers via `--tw-shadow` (inset 1px hairline)
 * rather than `border-r`/`border-l`: Tailwind's table preflight uses
 * `border-collapse: collapse`, where Chrome does not move collapsed borders
 * with `position: sticky` cells during horizontal scroll. Using `--tw-shadow`
 * also composes independently with `TableHeader`'s `--tw-inset-shadow` bottom
 * rule.
 */
const PINNED_EDGE_SHADOW =
  "[[data-overflow-left]_&]:data-[pinned-edge=left]:shadow-[inset_-1px_0_0_var(--border)] [[data-overflow-right]_&]:data-[pinned-edge=right]:shadow-[inset_1px_0_0_var(--border)]";
const PINNED_HEAD = `data-[pinned]:z-20 data-[pinned]:bg-table-header ${PINNED_EDGE_SHADOW}`;
const PINNED_CELL = `data-[pinned]:z-20 data-[pinned]:bg-card ${PINNED_EDGE_SHADOW}`;
const STICKY_FIRST_EDGE =
  "first:sticky first:left-0 first:z-20 [[data-overflow-left]_&]:first:shadow-[inset_-1px_0_0_var(--border)]";
const STICKY_FIRST_HEAD = `${STICKY_FIRST_EDGE} first:bg-table-header`;
const STICKY_FIRST_CELL = `${STICKY_FIRST_EDGE} first:bg-card`;

const HORIZONTAL_SCROLLBAR =
  "[scrollbar-color:color-mix(in_srgb,var(--muted-foreground)_55%,transparent)_transparent] [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-track]:border-t [&::-webkit-scrollbar-track]:border-border [&::-webkit-scrollbar-track]:bg-muted/30 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-2 [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-muted-foreground/45 [&::-webkit-scrollbar-thumb]:bg-clip-content hover:[&::-webkit-scrollbar-thumb]:bg-muted-foreground/75";

/** Inset so the frame's own border and rounded corners never clip it. */
const KEYBOARD_FOCUS_RING = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

const StickyFirstColumnContext = React.createContext(false);
const FillsHeightContext = React.createContext(false);

/**
 * Under `fillsHeight` the header row sticks to the top of the scroller. The
 * sticky `thead` is its own stacking layer above every body cell, pinned ones
 * included. `TableHeader` paints the header's bottom rule on every `th` via
 * `--tw-inset-shadow` so opaque sticky/pinned header cells never cover it and
 * it composes independently with `PINNED_EDGE_SHADOW`'s `--tw-shadow`.
 */
const STICKY_HEADER = "sticky top-0 z-30";

type TableOverflowHandler = (overflow: {
  readonly left: boolean;
  readonly right: boolean;
  readonly pinnedLeft: number;
  readonly pinnedRight: number;
}) => void;

type TableProps = React.ComponentProps<"table"> & {
  /**
   * Keep the first cell of every row in view while the other columns scroll
   * sideways, on an opaque surface that still takes the row's hover and
   * selected wash. For hand-built tables; `DataTable` pins through TanStack.
   */
  stickyFirstColumn?: boolean;
  /**
   * Let tall tables scroll inside the page's viewport-bounded frame instead of
   * growing the page: short tables hug their rows cleanly, while taller tables
   * cap at the available height, scroll both ways, and keep the header row in
   * view. Only for a frame bounded by the viewport (`DataTable`'s
   * `fillsViewport`); without it vertical scrolling belongs to the page.
   */
  fillsHeight?: boolean;
  /**
   * Classes for the scrolling container. Without `fillsHeight` it scrolls
   * sideways only and vertical scrolling belongs to the page, so do not give
   * it a max height; a table whose rows must scroll uses `fillsHeight`.
   */
  containerClassName?: string;
  /**
   * Kept for caller compatibility; edge fades were removed in favor of crisp
   * pinned dividers and an obvious horizontal scrollbar.
   */
  trailingPinnedWidth?: number;
  /** Optional ref to the horizontal scrolling container. */
  scrollerRef?: React.RefObject<HTMLDivElement | null>;
  /**
   * Fires whenever horizontal overflow edges change, with how far the pinned
   * columns reach in from each side (px) so scroll cues can sit past them.
   */
  onOverflowChange?: TableOverflowHandler;
  /**
   * Names the scrolling container. While columns lie past an edge it then
   * joins the tab order as a named region, so a keyboard reader can scroll it
   * with the arrow keys; it rings only for keyboard focus.
   */
  scrollerLabel?: string;
};

function useNotifyOverflowChange(hidden: ScrollerEdges, onOverflowChange: TableOverflowHandler | undefined): void {
  React.useEffect(() => {
    onOverflowChange?.({
      left: hidden.left,
      right: hidden.right,
      pinnedLeft: hidden.pinnedLeft,
      pinnedRight: hidden.pinnedRight,
    });
  }, [hidden.left, hidden.right, hidden.pinnedLeft, hidden.pinnedRight, onOverflowChange]);
}

function scrollerRegionProps(
  scrollerLabel: string | undefined,
  hidden: ScrollerEdges,
): Pick<React.ComponentProps<"div">, "role" | "aria-label" | "tabIndex"> & { readonly keyboardScrollable: boolean } {
  const keyboardScrollable = scrollerLabel !== undefined && (hidden.left || hidden.right);
  if (!keyboardScrollable) return { keyboardScrollable: false };
  return {
    keyboardScrollable: true,
    role: "region",
    "aria-label": scrollerLabel,
    tabIndex: 0,
  };
}

function presenceAttr(active: boolean): "" | undefined {
  return active ? "" : undefined;
}

function withoutDeprecatedTableProps(props: TableProps): Omit<TableProps, "trailingPinnedWidth"> {
  const next = { ...props };
  delete next.trailingPinnedWidth;
  return next;
}

/**
 * A table that never hides a column for lack of width: the columns scroll
 * sideways inside their own container with a clearly visible scrollbar, and
 * pinned columns show a crisp 1px divider while more lies past them (no edge
 * fade or blur over cells). Under `fillsHeight` the rows scroll too, below a
 * header row that stays in view.
 */
function Table(rawProps: TableProps) {
  const {
    className,
    stickyFirstColumn = false,
    fillsHeight = false,
    containerClassName,
    scrollerRef: externalScrollerRef,
    onOverflowChange,
    scrollerLabel,
    ...props
  } = withoutDeprecatedTableProps(rawProps);
  const internalScrollerRef = React.useRef<HTMLDivElement>(null);
  const scrollerRef = externalScrollerRef ?? internalScrollerRef;
  const hidden = useHiddenEdges(scrollerRef);
  const { keyboardScrollable, ...regionProps } = scrollerRegionProps(scrollerLabel, hidden);

  useNotifyOverflowChange(hidden, onOverflowChange);

  return (
    <StickyFirstColumnContext.Provider value={stickyFirstColumn}>
      <FillsHeightContext.Provider value={fillsHeight}>
        <div
          data-slot="table-frame"
          data-fills-height={presenceAttr(fillsHeight)}
          data-overflow-left={presenceAttr(hidden.left)}
          data-overflow-right={presenceAttr(hidden.right)}
          className={cn("relative w-full min-w-0", fillsHeight && "flex min-h-0 flex-col")}
        >
          <div
            ref={scrollerRef}
            data-slot="table-container"
            {...regionProps}
            className={cn(
              "relative w-full",
              fillsHeight ? "isolate min-h-0 overflow-auto" : "overflow-x-auto",
              HORIZONTAL_SCROLLBAR,
              keyboardScrollable && KEYBOARD_FOCUS_RING,
              containerClassName,
            )}
          >
            <table
              data-slot="table"
              data-sticky-first-column={presenceAttr(stickyFirstColumn)}
              className={cn("w-full caption-bottom text-sm", className)}
              {...props}
            />
          </div>
        </div>
      </FillsHeightContext.Provider>
    </StickyFirstColumnContext.Provider>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  const fillsHeight = React.useContext(FillsHeightContext);
  return (
    <thead
      data-slot="table-header"
      className={cn(
        "[&_tr]:border-b-0 [&_th]:inset-shadow-[0_-1px_0_var(--border)]",
        fillsHeight && STICKY_HEADER,
        className,
      )}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn("border-t bg-table-header font-medium [&>tr]:last:border-b-0", className)}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b hover:[&>td]:bg-table-row-hover has-aria-expanded:[&>td]:bg-table-row-hover data-[state=selected]:[&>td]:bg-table-row-selected [&>td]:transition-colors motion-reduce:transition-none motion-reduce:[&>td]:transition-none",
        className,
      )}
      {...props}
    />
  );
}

/**
 * A header cell. A pinned one (`data-pinned`, or the first cell under
 * `stickyFirstColumn`) paints the header band so columns scroll beneath it.
 */
function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  const stickyFirstColumn = React.useContext(StickyFirstColumnContext);
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        PINNED_HEAD,
        stickyFirstColumn && STICKY_FIRST_HEAD,
        className,
      )}
      {...props}
    />
  );
}

/**
 * A body cell. A pinned one (`data-pinned`, or the first cell under
 * `stickyFirstColumn`) paints the card surface so columns scroll beneath it;
 * the row's hover and selected wash still win over that surface.
 */
function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  const stickyFirstColumn = React.useContext(StickyFirstColumnContext);
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "relative p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&_[role=checkbox]]:relative [&_[role=checkbox]]:z-10 [&_button]:relative [&_button]:z-10 [&>[role=checkbox]]:translate-y-[2px]",
        PINNED_CELL,
        stickyFirstColumn && STICKY_FIRST_CELL,
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return (
    <caption data-slot="table-caption" className={cn("mt-4 text-sm text-muted-foreground", className)} {...props} />
  );
}

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
