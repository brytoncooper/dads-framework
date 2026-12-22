import { DATA_TABLE_EXPORT_MAX_ROWS, type DataTableExportRows } from "./fetch-export-pages.js";

/**
 * The export loader for tables that already hold every row in memory
 * (client-side filtering and paging). Give it the filtered, sorted rows from
 * before paging; it keeps the first `maxRows` and says whether any were cut.
 */
export function localExportRows<Row>(
  rows: readonly Row[],
  { maxRows = DATA_TABLE_EXPORT_MAX_ROWS }: { readonly maxRows?: number } = {},
): Promise<DataTableExportRows<Row>> {
  return Promise.resolve({
    rows: rows.slice(0, maxRows),
    truncated: rows.length > maxRows,
  });
}
