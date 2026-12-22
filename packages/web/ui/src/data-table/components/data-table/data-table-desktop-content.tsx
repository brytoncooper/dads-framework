import type { Table } from "@tanstack/react-table";
import * as React from "react";

import { TableBody, TableCell, TableHeader, TableRow } from "../../../display/index.js";
import { cn } from "../../../elements/index.js";

import { usePinnedColumnOffsets } from "../../hooks/use-pinned-column-offsets.js";
import { type DataTableRowGroupOf, startsRowGroup } from "../../lib/row-groups.js";
import { DataTableBodyRow } from "./data-table-body-row.js";
import { DataTableHeaderCell } from "./data-table-header-cell.js";
import { DataTableHiddenColumnsNote } from "./data-table-hidden-columns-note.js";
import { DataTableScrollFrame, readTableHeaderClassName } from "./data-table-scroll-frame.js";
import { DataTableTopBar } from "./data-table-top-bar.js";
import { type DataTableTopBarContent, UNREPORTED_TOP_BAR_CONTENT } from "./data-table-top-bar-context.js";

/**
 * The table on a wide screen: one frame holding the page's toolbar as its top
 * bar, the page's own band, and the scrolling table.
 */
export function DataTableDesktopContent<TData>({
  table,
  toolbar,
  contentHeader,
  isUpdating,
  contentClassName,
  fillsHeight,
  rowGroupOf,
  emptyState,
}: {
  readonly table: Table<TData>;
  readonly toolbar: React.ReactNode;
  readonly contentHeader: React.ReactNode;
  readonly isUpdating: boolean;
  readonly contentClassName: string | undefined;
  readonly fillsHeight: boolean;
  readonly rowGroupOf: DataTableRowGroupOf<TData> | undefined;
  readonly emptyState: React.ReactNode;
}) {
  const [topBarContent, setTopBarContent] = React.useState<DataTableTopBarContent>(UNREPORTED_TOP_BAR_CONTENT);
  const hasToolbar = React.Children.toArray(toolbar).length > 0;

  return (
    <>
      {/* The Columns menu counts hidden columns itself, so the note is only
          for a table without one, which would otherwise leave them no way back. */}
      {hasToolbar && topBarContent.hasColumnsMenu ? null : <DataTableHiddenColumnsNote table={table} />}
      <div
        data-slot="data-table-content"
        aria-busy={isUpdating || undefined}
        className={cn(contentClassName ?? "overflow-hidden rounded-md border", fillsHeight && "flex min-h-0 flex-col")}
      >
        {hasToolbar ? (
          <DataTableTopBar isEmpty={!topBarContent.drawsControls} onContentChange={setTopBarContent}>
            {toolbar}
          </DataTableTopBar>
        ) : null}
        {contentHeader}
        <DesktopTable table={table} fillsHeight={fillsHeight} rowGroupOf={rowGroupOf} emptyState={emptyState} />
      </div>
    </>
  );
}

function DesktopTable<TData>({
  table,
  fillsHeight,
  rowGroupOf,
  emptyState,
}: {
  readonly table: Table<TData>;
  readonly fillsHeight: boolean;
  readonly rowGroupOf: DataTableRowGroupOf<TData> | undefined;
  readonly emptyState: React.ReactNode;
}) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const pinnedOffsets = usePinnedColumnOffsets(scrollerRef, table);
  const { rows } = table.getRowModel();
  const columnCount = table.getVisibleLeafColumns().length;

  return (
    <DataTableScrollFrame scrollerRef={scrollerRef} fillsHeight={fillsHeight}>
      <TableHeader className={readTableHeaderClassName(fillsHeight)}>
        {table.getHeaderGroups().map(({ id, headers }) => (
          <TableRow key={id}>
            {headers.map((header) => (
              <DataTableHeaderCell
                key={header.id}
                header={header}
                table={table}
                isLastColumn={header === headers.at(-1)}
                pinnedOffsets={pinnedOffsets}
              />
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={columnCount} className="h-24 text-center">
              {emptyState}
            </TableCell>
          </TableRow>
        ) : null}
        {rows.map((row, index) => (
          <React.Fragment key={row.id}>
            {rowGroupOf !== undefined && startsRowGroup(rows, index, rowGroupOf) ? (
              <TableRow data-slot="data-table-group-row">
                <TableCell
                  colSpan={columnCount}
                  className="bg-muted/50 py-1.5 font-semibold text-muted-foreground text-xs"
                >
                  {rowGroupOf(row.original).label}
                </TableCell>
              </TableRow>
            ) : null}
            <DataTableBodyRow row={row} pinnedOffsets={pinnedOffsets} />
          </React.Fragment>
        ))}
      </TableBody>
    </DataTableScrollFrame>
  );
}
