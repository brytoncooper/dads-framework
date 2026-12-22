import type { CellValue, Workbook, Worksheet } from "exceljs";

import { applyGridCellStyle } from "./grid-cell-style.js";
import { applyGridPrintSetup } from "./grid-print-setup.js";
import {
  LAST_EXCEL_COLUMN,
  LAST_EXCEL_ROW,
  requireIntegerInRange,
  requirePositiveFinite,
  validateMergeRange,
} from "./grid-validation.js";
import type { WorkbookGridCell, WorkbookGridSheetSpec } from "./workbook-grid-spec.js";

export function writeGridSheet(workbook: Workbook, spec: WorkbookGridSheetSpec): void {
  const views = buildFrozenViews(spec);
  const widths = spec.columnWidths.map((width, index) =>
    requirePositiveFinite(width, `Column width at index ${String(index)} on sheet "${spec.sheetName}"`),
  );
  const rowHeights = (spec.rowHeights ?? []).map(({ row, height }) => ({
    row: requireIntegerInRange(row, 1, LAST_EXCEL_ROW, `Row height row on sheet "${spec.sheetName}"`),
    height: requirePositiveFinite(height, `Row height for row ${String(row)} on sheet "${spec.sheetName}"`),
  }));
  const merges = (spec.merges ?? []).map((range) => validateMergeRange(range, spec.sheetName));
  const filterHeaderRow = validateFilterHeaderRow(spec);

  const sheet = workbook.addWorksheet(spec.sheetName, { views });
  sheet.columns = widths.map((width) => ({ width }));
  for (const { row, height } of rowHeights) sheet.getRow(row).height = height;
  for (const cell of spec.cells) writeGridCell(sheet, cell);
  // Merging copies the top-left cell's style across the range, so cells come first.
  for (const range of merges) sheet.mergeCells(range);
  if (filterHeaderRow !== undefined) {
    sheet.autoFilter = {
      from: { row: filterHeaderRow, column: 1 },
      to: { row: Math.max(sheet.rowCount, filterHeaderRow), column: widths.length },
    };
  }
  applyGridPrintSetup(sheet, spec);
}

function buildFrozenViews(
  spec: WorkbookGridSheetSpec,
): { readonly state: "frozen"; readonly xSplit: number; readonly ySplit: number }[] {
  if (spec.frozen === undefined) return [];
  const xSplit = requireIntegerInRange(
    spec.frozen.columns,
    0,
    LAST_EXCEL_COLUMN,
    `Frozen columns on sheet "${spec.sheetName}"`,
  );
  const ySplit = requireIntegerInRange(spec.frozen.rows, 0, LAST_EXCEL_ROW, `Frozen rows on sheet "${spec.sheetName}"`);
  return [{ state: "frozen", xSplit, ySplit }];
}

function validateFilterHeaderRow(spec: WorkbookGridSheetSpec): number | undefined {
  if (spec.filterHeaderRow === undefined) return undefined;
  if (spec.columnWidths.length === 0) {
    throw new Error(`Sheet "${spec.sheetName}" cannot enable filterHeaderRow without at least one columnWidth.`);
  }
  return requireIntegerInRange(spec.filterHeaderRow, 1, LAST_EXCEL_ROW, `filterHeaderRow on sheet "${spec.sheetName}"`);
}

function writeGridCell(sheet: Worksheet, spec: WorkbookGridCell): void {
  if (!isPosition(spec.row, LAST_EXCEL_ROW) || !isPosition(spec.column, LAST_EXCEL_COLUMN)) {
    throw new Error(
      `The "${sheet.name}" sheet has no cell at row ${String(spec.row)}, column ${String(spec.column)}; both count from 1.`,
    );
  }
  const cell = sheet.getCell(spec.row, spec.column);
  if (spec.value !== undefined) cell.value = gridCellValue(spec.value, cell.address);
  if (spec.style !== undefined) applyGridCellStyle(cell, spec.style);
}

function isPosition(value: number, last: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= last;
}

/** Strings stay text even when they start with `=`; only a formula object becomes a formula. */
function gridCellValue(value: NonNullable<WorkbookGridCell["value"]>, address: string): CellValue {
  if (typeof value === "string") return value;
  if (typeof value === "number") return finiteNumber(value, address);
  const formula = value.formula.trim();
  if (formula === "" || formula.startsWith("=")) {
    throw new Error(`The formula in cell ${address} must be formula text without a leading "=".`);
  }
  return {
    formula,
    result: typeof value.result === "number" ? finiteNumber(value.result, address) : value.result,
  };
}

function finiteNumber(value: number, address: string): number {
  if (!Number.isFinite(value)) throw new Error(`Cell ${address} holds ${String(value)}, which Excel cannot store.`);
  return value;
}
