/** One page of a list query: its rows and the list's full count. */
export type DataTableExportPage<Row> = {
  readonly items: readonly Row[];
  readonly meta: { readonly total: number };
};

/** The rows an export holds, and whether the row cap cut the list short. */
export type DataTableExportRows<Row> = {
  readonly rows: readonly Row[];
  /** True when the list holds more rows than the export kept. */
  readonly truncated: boolean;
};

export type FetchExportPagesOptions = {
  /** Rows asked for per request. Defaults to `DATA_TABLE_EXPORT_PER_PAGE`. */
  readonly perPage?: number;
  /** The most rows an export gathers. Defaults to `DATA_TABLE_EXPORT_MAX_ROWS`. */
  readonly maxRows?: number;
};

/** Rows asked for per request; matches the table's own largest page. */
export const DATA_TABLE_EXPORT_PER_PAGE = 100;

/** The most rows one export holds. */
export const DATA_TABLE_EXPORT_MAX_ROWS = 10_000;

/**
 * Gathers every row a list query represents by asking for its pages one after
 * another, starting at page 1, so an export holds what the table shows across
 * all of its pages with no new endpoint. It stops once it holds `total` rows,
 * once it reaches `maxRows`, or at a page that comes back empty (the list
 * shrank while paging). A list longer than `maxRows` keeps its first
 * `maxRows` rows and reports `truncated`.
 */
export async function fetchExportPages<Row>(
  fetchPage: (page: number, perPage: number) => Promise<DataTableExportPage<Row>>,
  { perPage = DATA_TABLE_EXPORT_PER_PAGE, maxRows = DATA_TABLE_EXPORT_MAX_ROWS }: FetchExportPagesOptions = {},
): Promise<DataTableExportRows<Row> & { readonly total: number }> {
  const rows: Row[] = [];
  let total = 0;
  let page = 1;

  while (rows.length < maxRows) {
    const result = await fetchPage(page, perPage);
    total = result.meta.total;
    rows.push(...result.items);
    if (result.items.length === 0 || rows.length >= total) break;
    page += 1;
  }

  const kept = rows.length > maxRows ? rows.slice(0, maxRows) : rows;
  return {
    rows: kept,
    total,
    truncated: total > kept.length && kept.length >= maxRows,
  };
}
