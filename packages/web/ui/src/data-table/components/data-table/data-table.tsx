import { type Table as TanstackTable } from "@tanstack/react-table";
import * as React from "react";

import { Button, cn } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { useIsPhoneWidth } from "../../hooks/use-is-phone-width.js";
import { clearClearableColumnFilters, hasClearableColumnFilters } from "../../lib/clearable-column-filters.js";
import { type DataTableRowGroupOf } from "../../lib/row-groups.js";
import { DataTableCardList } from "./data-table-card-list.js";
import { DataTableDesktopContent } from "./data-table-desktop-content.js";
import { DataTableFilterPopoverStateProvider } from "./data-table-filter-popover-state.js";
import { DataTablePagination } from "./data-table-pagination.js";

type DataTableProps<TData> = React.ComponentProps<"div"> & {
  table: TanstackTable<TData>;
  actionBar?: React.ReactNode;
  /**
   * The table's controls, normally a `DataTableToolbar` (search, filter pills,
   * applied chips, Columns menu). On wide screens they become the table's top
   * bar: drawn inside the frame, above the column headers, on the header
   * surface. On phones they stay above the cards.
   */
  children?: React.ReactNode;
  /** Keep existing rows readable while a background query refreshes them. */
  isUpdating?: boolean;
  /** Replaces the default `overflow-hidden rounded-md border` frame around the table. */
  contentClassName?: string;
  /** Show the selected-row count only for workflows that opt into selection. */
  withSelectionStatus?: boolean;
  /**
   * What the no-rows row says. Name the resource — "No orders match these filters." beats
   * "No results.", which makes the reader work out what did not match.
   *
   * This row is only ever reached with a filter active: a list that is empty
   * with *no* filter must not render a table at all (see `readListEmptiness`),
   * so the row always offers a way to clear the filter that caused it.
   */
  emptyMessage?: React.ReactNode;
  /**
   * Clears every narrowing the page owns outside the table's column filters:
   * status tabs, direction tabs, date ranges held in search params. When
   * given, the no-rows row always offers Clear Filters and calls this after
   * clearing the clearable column filters. A page whose default view is
   * already narrowed passes it so that view can be widened from its own
   * empty result.
   */
  onClearFilters?: () => void;
  /**
   * Groups the rows on the page under a full-width heading row (a heading on
   * phones) wherever a row's group key differs from the row before it. The
   * caller sorts the rows so each group's rows sit together.
   */
  rowGroupOf?: DataTableRowGroupOf<TData>;
  /**
   * For the one main table of a desktop list page: a short table hugs its rows
   * with the paginator directly beneath, while a taller one caps at the height
   * the page leaves it, scrolls its rows under a header that stays in view,
   * and keeps the paginator on screen. A minimum height keeps rows readable on
   * short screens, where the page scrolls instead.
   *
   * The table marks itself `data-fills-viewport`; the page around it must be
   * bounded to the viewport and lay it out in a flex column. Phones keep page
   * scrolling, because their rows are cards. Pass the same to the page's
   * `DataTableSkeleton` so loading holds the same frame.
   */
  fillsViewport?: boolean;
  /**
   * A band drawn inside the table frame, desktop only, under the top bar and
   * above the column headers. Phones, whose rows are cards, never render it.
   */
  contentHeader?: React.ReactNode;
  /** Show the footer paginator; set false for fixed-size previews such as reports. */
  showPagination?: boolean;
};

/**
 * The shared list table. Its `children` (the toolbar) are the table's top bar:
 * on wide screens they sit inside the frame above the column headers; on
 * phones they sit above the cards.
 *
 * It never hides a column for lack of width: on wide screens the identifying
 * and actions columns stay pinned while the rest scroll sideways, and on
 * phones each row becomes a card that opens its record, or, with no record
 * link, expands to every field, the reader-hidden ones included. Only the
 * reader hides columns, through the toolbar's Columns menu, whose button
 * counts them; a table with no such menu shows a note with Show All instead.
 * Phones have neither, since their cards hide nothing.
 *
 * Vertical scrolling belongs to the page unless the page opts into
 * `fillsViewport`.
 */
export function DataTable<TData>({
  table,
  actionBar,
  isUpdating = false,
  contentClassName,
  withSelectionStatus = false,
  emptyMessage,
  onClearFilters,
  rowGroupOf,
  fillsViewport = false,
  contentHeader,
  showPagination = true,
  children,
  className,
  ...props
}: DataTableProps<TData>) {
  const isPhoneWidth = useIsPhoneWidth();
  const fillsFrame = fillsViewport && !isPhoneWidth;
  const emptyState = <DataTableEmptyState table={table} emptyMessage={emptyMessage} onClearFilters={onClearFilters} />;
  return (
    <DataTableFilterPopoverStateProvider>
      <div
        {...props}
        data-slot="data-table"
        data-fills-viewport={fillsFrame ? "" : undefined}
        className={cn(
          "relative flex min-w-0 w-full flex-col gap-2.5",
          fillsFrame && readFilledFrameClassName(table.getRowModel().rows.length),
          className,
        )}
      >
        {isUpdating && <DataTableUpdateStatus />}
        {isPhoneWidth ? (
          <>
            {children}
            <DataTablePhoneContent
              table={table}
              isUpdating={isUpdating}
              rowGroupOf={rowGroupOf}
              emptyState={emptyState}
            />
          </>
        ) : (
          <DataTableDesktopContent
            table={table}
            toolbar={children}
            contentHeader={contentHeader}
            isUpdating={isUpdating}
            contentClassName={contentClassName}
            fillsHeight={fillsFrame}
            rowGroupOf={rowGroupOf}
            emptyState={emptyState}
          />
        )}
        <DataTableFooter
          table={table}
          showPagination={showPagination}
          withSelectionStatus={withSelectionStatus}
          actionBar={actionBar}
        />
      </div>
    </DataTableFilterPopoverStateProvider>
  );
}

/** Fewer rows than this never need the taller floor. */
const TALL_TABLE_ROWS = 4;

/**
 * Under `fillsViewport` the table takes the height the page leaves it, above
 * a floor that keeps its rows readable on short screens.
 */
function readFilledFrameClassName(rowCount: number): string {
  return rowCount >= TALL_TABLE_ROWS ? "min-h-96 flex-1" : "min-h-60 flex-1";
}

function DataTablePhoneContent<TData>({
  table,
  isUpdating,
  rowGroupOf,
  emptyState,
}: {
  readonly table: TanstackTable<TData>;
  readonly isUpdating: boolean;
  readonly rowGroupOf: DataTableRowGroupOf<TData> | undefined;
  readonly emptyState: React.ReactNode;
}) {
  return (
    <div data-slot="data-table-content" aria-busy={isUpdating || undefined}>
      {table.getRowModel().rows.length > 0 ? (
        <DataTableCardList table={table} rowGroupOf={rowGroupOf} />
      ) : (
        <div className="flex h-24 items-center justify-center rounded-md border bg-card p-3">{emptyState}</div>
      )}
    </div>
  );
}

function DataTableFooter<TData>({
  table,
  showPagination,
  withSelectionStatus,
  actionBar,
}: {
  readonly table: TanstackTable<TData>;
  readonly showPagination: boolean;
  readonly withSelectionStatus: boolean;
  readonly actionBar: React.ReactNode;
}) {
  const selectionActions = table.getFilteredSelectedRowModel().rows.length > 0 ? actionBar : null;
  if (!showPagination && !selectionActions) return null;
  return (
    <div className="flex shrink-0 flex-col gap-2.5">
      {showPagination ? <DataTablePagination table={table} withSelectionStatus={withSelectionStatus} /> : null}
      {selectionActions}
    </div>
  );
}

function DataTableUpdateStatus() {
  const t = useDataTableCopy();
  return (
    <div
      data-slot="data-table-update-status"
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 top-0 z-40 h-0.5 overflow-hidden rounded-full bg-primary/15"
    >
      <div aria-hidden="true" className="h-full w-full animate-pulse bg-primary motion-reduce:animate-none" />
      <span className="sr-only">{t("dataTable.state.updating")}</span>
    </div>
  );
}

function DataTableEmptyState<TData>({
  table,
  emptyMessage,
  onClearFilters,
}: {
  readonly table: TanstackTable<TData>;
  readonly emptyMessage: React.ReactNode;
  readonly onClearFilters: (() => void) | undefined;
}) {
  const t = useDataTableCopy();
  const offersClearFilters = onClearFilters !== undefined || hasClearableColumnFilters(table);
  return (
    <div className="flex items-center justify-center gap-1.5">
      <span className="text-muted-foreground">
        {emptyMessage ?? t(offersClearFilters ? "dataTable.state.noResults" : "dataTable.state.emptyView")}
      </span>
      {offersClearFilters && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            clearClearableColumnFilters(table);
            onClearFilters?.();
          }}
        >
          {t("dataTable.action.clearFilters")}
        </Button>
      )}
    </div>
  );
}
