/**
 * Placeholder accessor attached by `useDataTable` to display columns that opt
 * into manual sorting without an `accessorKey`/`accessorFn`. TanStack Table
 * requires `column.accessorFn` for `getCanSort()` to return true, while
 * `exportColumnsFromTable` skips this sentinel so display columns without
 * `meta.exportValue` never export blank columns.
 */
export function manualSortPlaceholderAccessor(): null {
  return null;
}
