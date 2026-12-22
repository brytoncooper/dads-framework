import type { ColumnDef } from "@tanstack/react-table";

import { manualSortPlaceholderAccessor } from "./manual-sort-accessor.js";

/** The page's columns with what the whole table asks of each one filled in. */
export function prepareColumns<TData>(
  columns: readonly ColumnDef<TData>[],
  { filterInHeader }: { readonly filterInHeader: boolean },
): ColumnDef<TData>[] {
  return columns.map((column) => withSortAccessor(filterInHeader ? withHeaderFilter(column) : column));
}

function withHeaderFilter<TData>(column: ColumnDef<TData>): ColumnDef<TData> {
  if (column.enableColumnFilter !== true || column.meta?.variant === undefined) return column;
  return { ...column, meta: { ...column.meta, filterInHeader: true } };
}

/**
 * The table always sorts on the server, so TanStack never sorts rows itself;
 * but without an accessor its `getCanSort()` still answers false even when
 * the column sets `enableSorting: true`.
 */
function withSortAccessor<TData>(column: ColumnDef<TData>): ColumnDef<TData> {
  if (column.enableSorting !== true || hasOwnValue(column)) return column;
  return { ...column, accessorFn: manualSortPlaceholderAccessor };
}

function hasOwnValue<TData>(column: ColumnDef<TData>): boolean {
  return "accessorKey" in column || "accessorFn" in column || "columns" in column;
}
