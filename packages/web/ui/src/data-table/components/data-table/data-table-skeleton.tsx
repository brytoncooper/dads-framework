import type * as React from "react";

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../display/index.js";
import { Skeleton, cn } from "../../../elements/index.js";
import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { useIsPhoneWidth } from "../../hooks/use-is-phone-width.js";
import { DataTableTopBarBand } from "./data-table-top-bar.js";

type ToolbarControlWidth = "narrow" | "medium" | "select" | "wide" | "extraWide" | "search";

const TOOLBAR_CONTROL_WIDTHS: Record<ToolbarControlWidth, string> = {
  narrow: "w-24",
  medium: "w-32",
  select: "w-36",
  wide: "w-44",
  extraWide: "w-48",
  search: "w-40 lg:w-56",
};

type DataTableSkeletonProps = React.ComponentProps<"div"> & {
  columnCount: number;
  rowCount?: number;
  filterWidths?: readonly ToolbarControlWidth[];
  actionWidths?: readonly ToolbarControlWidth[];
  cellWidths?: string[];
  withPagination?: boolean;
  withSelectionStatus?: boolean;
  shrinkZero?: boolean;
  loadingLabel?: string;
  /**
   * The loading stand-in for a `DataTable` with `fillsViewport`: it takes the
   * same viewport-bounded frame, so the paginator sits where it will stay and
   * the page does not jump when the rows arrive.
   */
  fillsViewport?: boolean;
};

/**
 * The loading stand-in for a DataTable, drawn in the same shape the table
 * will take: a table on wide screens with its toolbar placeholder in the frame
 * as the top bar, a stack of cards under the toolbar on phones.
 */
export function DataTableSkeleton({
  columnCount,
  rowCount = 10,
  filterWidths,
  actionWidths,
  cellWidths,
  withPagination = true,
  withSelectionStatus,
  shrinkZero,
  loadingLabel,
  fillsViewport = false,
  className,
  ...props
}: DataTableSkeletonProps) {
  const t = useDataTableCopy();
  const isPhoneWidth = useIsPhoneWidth();
  const fillsFrame = fillsViewport && !isPhoneWidth;
  const toolbar = (
    <DataTableSkeletonToolbar filterWidths={filterWidths} actionWidths={actionWidths} isInTopBar={!isPhoneWidth} />
  );

  return (
    <div
      {...props}
      role="status"
      aria-label={loadingLabel ?? t("dataTable.state.loading")}
      data-slot="data-table-skeleton"
      data-fills-viewport={fillsFrame ? "" : undefined}
      className={cn("flex min-w-0 w-full flex-col gap-2.5", fillsFrame && "min-h-60 flex-1", className)}
    >
      {isPhoneWidth ? (
        <>
          {toolbar}
          <DataTableCardsSkeleton rowCount={rowCount} />
        </>
      ) : (
        <DataTableDesktopSkeleton
          toolbar={toolbar}
          fillsHeight={fillsFrame}
          columnCount={columnCount}
          cellWidths={cellWidths}
          rowCount={rowCount}
          shrinkZero={shrinkZero}
        />
      )}
      {withPagination && <DataTableSkeletonPagination withSelectionStatus={withSelectionStatus} />}
    </div>
  );
}

function DataTableCardsSkeleton({ rowCount }: { readonly rowCount: number }) {
  return (
    <ul aria-hidden="true" data-slot="data-table-skeleton-cards" className="flex flex-col gap-2">
      {Array.from({ length: rowCount }).map((_, index) => (
        <li key={index} className="flex flex-col gap-2 rounded-md border bg-card p-3">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="mt-1 h-8 w-36" />
        </li>
      ))}
    </ul>
  );
}

function DataTableSkeletonToolbar({
  filterWidths = [],
  actionWidths = [],
  isInTopBar,
}: {
  filterWidths: readonly ToolbarControlWidth[] | undefined;
  actionWidths: readonly ToolbarControlWidth[] | undefined;
  /** The top bar brings its own padding, as it does for the live toolbar. */
  isInTopBar: boolean;
}) {
  if (filterWidths.length === 0 && actionWidths.length === 0) return null;

  const controls = (
    <div
      data-slot="data-table-skeleton-toolbar"
      className={cn(
        "flex w-full flex-col flex-wrap gap-2 [@media(pointer:coarse)]:[&_[data-slot=skeleton]]:min-h-11 [@media(pointer:coarse)]:[&_[data-slot=skeleton]]:min-w-11 sm:flex-row sm:items-center sm:justify-between",
        !isInTopBar && "p-1",
      )}
    >
      <div data-slot="data-table-skeleton-filters" className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {filterWidths.map((width, index) => (
          <Skeleton key={`${index}-${width}`} className={cn("h-8 border-dashed", TOOLBAR_CONTROL_WIDTHS[width])} />
        ))}
      </div>
      {actionWidths.length > 0 ? (
        <div
          data-slot="data-table-skeleton-actions"
          className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end"
        >
          {actionWidths.map((width, index) => (
            <Skeleton key={`${index}-${width}`} className={cn("h-8", TOOLBAR_CONTROL_WIDTHS[width])} />
          ))}
        </div>
      ) : null}
    </div>
  );
  return isInTopBar ? <DataTableTopBarBand>{controls}</DataTableTopBarBand> : controls;
}

function DataTableSkeletonPagination({ withSelectionStatus = false }: { withSelectionStatus: boolean | undefined }) {
  return (
    <div
      data-slot="data-table-skeleton-pagination"
      className="flex w-full shrink-0 flex-col flex-wrap gap-4 p-1 [@media(pointer:coarse)]:[&_[data-slot=skeleton]]:min-h-11 [@media(pointer:coarse)]:[&_[data-slot=skeleton]]:min-w-11 sm:flex-row sm:items-center sm:justify-between sm:gap-8"
    >
      {withSelectionStatus && <Skeleton className="h-8 w-40 shrink-0" />}
      <div className="flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 sm:ml-auto sm:w-auto sm:justify-end sm:gap-x-6 lg:gap-x-8">
        <div className="flex items-center gap-2">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-18" />
        </div>
        <div className="flex items-center justify-center font-medium text-sm">
          <Skeleton className="h-8 w-20" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="hidden size-8 lg:block" />
          <Skeleton className="size-8" />
          <Skeleton className="size-8" />
          <Skeleton className="hidden size-8 lg:block" />
        </div>
      </div>
    </div>
  );
}

function DataTableDesktopSkeleton({
  columnCount,
  cellWidths = ["auto"],
  rowCount,
  shrinkZero = false,
  toolbar,
  fillsHeight,
}: {
  toolbar: React.ReactNode;
  fillsHeight: boolean;
  columnCount: number;
  cellWidths: readonly string[] | undefined;
  rowCount: number;
  shrinkZero: boolean | undefined;
}) {
  const widths = Array.from({ length: columnCount }, (_, index) => cellWidths[index % cellWidths.length] ?? "auto");

  return (
    <div
      className={cn(
        "rounded-md border",
        fillsHeight &&
          "flex min-h-0 flex-col overflow-hidden [&>[data-slot=table-frame]]:flex [&>[data-slot=table-frame]]:min-h-0 [&>[data-slot=table-frame]]:flex-col",
      )}
    >
      {toolbar}
      <Table aria-hidden="true" {...(fillsHeight ? { containerClassName: "min-h-0 overflow-auto" } : {})}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {widths.map((width, j) => (
              <TableHead
                key={j}
                style={{
                  width: width,
                  minWidth: shrinkZero ? width : "auto",
                }}
              >
                <Skeleton className="h-6 w-full" />
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: rowCount }).map((_, i) => (
            <TableRow key={i} className="hover:bg-transparent">
              {widths.map((width, j) => (
                <TableCell
                  key={j}
                  style={{
                    width: width,
                    minWidth: shrinkZero ? width : "auto",
                  }}
                >
                  <Skeleton className="h-6 w-full" />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
