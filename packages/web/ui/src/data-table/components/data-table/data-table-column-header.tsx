import type { Column, SortDirection } from "@tanstack/react-table";
import { ChevronDown, ChevronsUpDown, ChevronUp } from "lucide-react";

import { cn } from "../../../elements/index.js";

import { DataTableColumnFilterPopover } from "./data-table-column-filter-popover.js";

type DataTableColumnHeaderProps<TData, TValue> = React.ComponentProps<"button"> & {
  column: Column<TData, TValue>;
  label: string;
};

/**
 * A column's header: its label, a sort button when the column sorts, and a
 * filter button when the column's filter lives in the header.
 */
export function DataTableColumnHeader<TData, TValue>({
  column,
  label,
  className,
  ...props
}: DataTableColumnHeaderProps<TData, TValue>) {
  const sortable = column.getCanSort();
  const heading = sortable ? (
    <SortButton {...props} column={column} label={label} className={className} />
  ) : (
    <span>{label}</span>
  );

  if (!showsHeaderFilter(column)) {
    return sortable ? heading : <div className={cn(className)}>{label}</div>;
  }
  return (
    <div className={sortable ? "inline-flex items-center gap-0.5" : cn("inline-flex items-center gap-1", className)}>
      {heading}
      <DataTableColumnFilterPopover column={column} label={label} />
    </div>
  );
}

function showsHeaderFilter<TData, TValue>(column: Column<TData, TValue>): boolean {
  const { enableColumnFilter, meta } = column.columnDef;
  return (
    meta?.filterInHeader === true &&
    meta.variant !== undefined &&
    (column.getCanFilter() || enableColumnFilter === true)
  );
}

function SortButton<TData, TValue>({
  column,
  label,
  className,
  onClick,
  ...props
}: DataTableColumnHeaderProps<TData, TValue>) {
  const sortState = column.getIsSorted();
  return (
    <button
      {...props}
      type="button"
      className={cn(
        "-ml-1.5 flex h-8 items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-accent focus:outline-none focus:ring-1 focus:ring-ring [&_svg]:size-4 [&_svg]:shrink-0",
        sortState === false ? "[&_svg]:text-muted-foreground" : "text-primary [&_svg]:text-primary",
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || isEndOfResize(column)) return;
        cycleColumnSort(column);
      }}
    >
      {label}
      <SortIcon sortState={sortState} />
    </button>
  );
}

function SortIcon({ sortState }: { readonly sortState: false | SortDirection }) {
  if (sortState === "desc") return <ChevronDown aria-hidden />;
  if (sortState === "asc") return <ChevronUp aria-hidden />;
  return <ChevronsUpDown aria-hidden />;
}

/**
 * True while this column is being resized or its resize just ended (the
 * handle clears the flag only after the drag's closing click), so the click
 * that finishes dragging the column edge never sorts it.
 */
function isEndOfResize<TData, TValue>(column: Column<TData, TValue>): boolean {
  return column.getIsResizing();
}

function cycleColumnSort<TData, TValue>(column: Column<TData, TValue>): void {
  const current = column.getIsSorted();
  if (current === false) {
    column.toggleSorting(false);
    return;
  }
  if (current === "asc") {
    column.toggleSorting(true);
    return;
  }
  column.clearSorting();
}
