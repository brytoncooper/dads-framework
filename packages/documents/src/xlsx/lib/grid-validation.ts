export const LAST_EXCEL_ROW = 1_048_576;
export const LAST_EXCEL_COLUMN = 16_384;

const MERGE_RANGE_PATTERN = /^([A-Z]+)([1-9]\d*):([A-Z]+)([1-9]\d*)$/i;

export function requirePositiveFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a finite number greater than 0, got ${String(value)}.`);
  }
  return value;
}

export function requireNonNegativeFinite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite number 0 or greater, got ${String(value)}.`);
  }
  return value;
}

export function requireIntegerInRange(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer from ${String(min)} to ${String(max)}, got ${String(value)}.`);
  }
  return value;
}

export function validateMergeRange(range: string, sheetName: string): string {
  const match = MERGE_RANGE_PATTERN.exec(range);
  if (match === null) {
    throw new Error(`Invalid merge range "${range}" on sheet "${sheetName}". Expected A1:B2 notation.`);
  }
  const start = parseMergeEndpoint(match[1], match[2], range, sheetName);
  const end = parseMergeEndpoint(match[3], match[4], range, sheetName);
  if (start.row > end.row || start.column > end.column) {
    throw new Error(`Merge range "${range}" on sheet "${sheetName}" is inverted.`);
  }
  if (start.row === end.row && start.column === end.column) {
    throw new Error(`Merge range "${range}" on sheet "${sheetName}" must span at least two cells.`);
  }
  return `${start.columnText}${String(start.row)}:${end.columnText}${String(end.row)}`;
}

function parseMergeEndpoint(
  columnRaw: string | undefined,
  rowRaw: string | undefined,
  range: string,
  sheetName: string,
): { readonly columnText: string; readonly column: number; readonly row: number } {
  if (columnRaw === undefined || rowRaw === undefined) {
    throw new Error(`Invalid merge range "${range}" on sheet "${sheetName}".`);
  }
  const column = parseExcelColumn(columnRaw);
  const row = Number(rowRaw);
  if (column === null || !Number.isSafeInteger(row) || row > LAST_EXCEL_ROW) {
    throw new Error(`Merge range "${range}" on sheet "${sheetName}" exceeds Excel worksheet bounds.`);
  }
  return { columnText: columnRaw.toUpperCase(), column, row };
}

function parseExcelColumn(letters: string): number | null {
  let column = 0;
  for (const char of letters.toUpperCase()) {
    column = column * 26 + (char.charCodeAt(0) - 64);
    if (column > LAST_EXCEL_COLUMN) return null;
  }
  return column >= 1 ? column : null;
}
