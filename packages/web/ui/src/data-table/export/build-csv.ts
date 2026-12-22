/**
 * Pure CSV assembly for table exports. The browser download lives in
 * `download-csv-file.ts`.
 */

/** What one export cell holds. Empty values leave the cell empty. */
export type DataTableExportCellValue = string | number | null | undefined;

/** One exportable column: its header and the cell value a row exports. */
export type DataTableExportColumn<Row> = {
  readonly id: string;
  readonly header: string;
  /** Cell value for the export. Formatting (dates, units) happens here. */
  readonly value: (row: Row) => DataTableExportCellValue;
};

export type BuildCsvOptions = {
  /**
   * Column ids to include, in this order. Omit to include every column. Ids
   * that match no column are ignored.
   */
  readonly columnIds?: readonly string[];
};

/**
 * Builds RFC-4180-style CSV text: CRLF row endings, fields quoted when they
 * contain a comma, quote, line break, or leading/trailing whitespace, with
 * embedded quotes doubled. The first row is the selected column headers.
 *
 * Cells carry names a person typed, so every field passes the formula guard
 * before it is quoted.
 */
export function buildCsv<Row>(
  columns: readonly DataTableExportColumn<Row>[],
  rows: readonly Row[],
  options: BuildCsvOptions = {},
): string {
  const selected = selectExportColumns(columns, options.columnIds);
  const lines = [selected.map((column) => escapeCsvField(column.header)).join(",")];
  for (const row of rows) {
    lines.push(selected.map((column) => escapeCsvField(column.value(row))).join(","));
  }
  return lines.join("\r\n");
}

/** The columns `columnIds` names, in that order; every column without it. */
export function selectExportColumns<Row>(
  columns: readonly DataTableExportColumn<Row>[],
  columnIds?: readonly string[],
): DataTableExportColumn<Row>[] {
  if (columnIds === undefined) return [...columns];
  return columnIds.flatMap((id) => {
    const column = columns.find((candidate) => candidate.id === id);
    return column === undefined ? [] : [column];
  });
}

/** Leading characters that make a spreadsheet read the cell as a formula. */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/** A plain decimal number, for example "-500.0000" or "1.2e3". */
const PLAIN_NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/** The placeholder a cell shows for a value that is not there. */
const MISSING_VALUE = "-";

/**
 * Blocks CSV formula injection. Excel and Sheets evaluate a cell that starts
 * with `=`, `+`, `-`, `@`, a tab, or a carriage return, and quoting does not
 * stop it. A leading apostrophe forces the cell to text.
 *
 * Numbers pass through (a negative reading such as "-5"), as do the lone dash
 * placeholder and empty text. Leading whitespace is trimmed before the test,
 * so " =1+1" cannot slip past a parser that trims the field itself.
 */
function neutralizeFormula(text: string): string {
  const probe = text.trimStart();
  if (probe === "" || probe === MISSING_VALUE) {
    return text;
  }
  // Tab and carriage return are lead characters themselves; trimStart would
  // strip them before the guard saw them, so test the raw first character.
  if (/^[\t\r]/.test(text)) {
    return `'${text}`;
  }
  if (!FORMULA_LEAD.test(probe) || PLAIN_NUMBER.test(probe)) {
    return text;
  }
  return `'${text}`;
}

function escapeCsvField(value: DataTableExportCellValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  const text = neutralizeFormula(String(value));
  if (/[",\n\r]/.test(text) || text !== text.trim()) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}
