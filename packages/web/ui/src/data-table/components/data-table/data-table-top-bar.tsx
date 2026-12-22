import type * as React from "react";

import { type DataTableTopBarContent, DataTableTopBarProvider } from "./data-table-top-bar-context.js";

/** The top bar band, shared by the live table and its loading skeleton so their geometry matches. */
const TOP_BAR_CLASS_NAME =
  "flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-table-header px-1.5 py-1 data-[empty]:hidden";

/**
 * The band inside the table frame, above the column headers, that holds the
 * page's toolbar. A toolbar with nothing to draw (no search, no controls, no
 * Columns menu, no applied chips) keeps the band mounted but hidden, so it can
 * report again when a chip appears.
 */
export function DataTableTopBar({
  isEmpty,
  onContentChange,
  children,
}: {
  readonly isEmpty: boolean;
  readonly onContentChange: (content: DataTableTopBarContent) => void;
  readonly children: React.ReactNode;
}) {
  return (
    <DataTableTopBarBand isEmpty={isEmpty}>
      <DataTableTopBarProvider onContentChange={onContentChange}>{children}</DataTableTopBarProvider>
    </DataTableTopBarBand>
  );
}

/** The bare band, for the loading skeleton's toolbar placeholder. */
export function DataTableTopBarBand({
  isEmpty = false,
  children,
}: {
  readonly isEmpty?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <div data-slot="data-table-top-bar" data-empty={isEmpty ? "" : undefined} className={TOP_BAR_CLASS_NAME}>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
