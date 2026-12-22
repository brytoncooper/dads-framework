import type { Worksheet } from "exceljs";

import { requireIntegerInRange, requireNonNegativeFinite } from "./grid-validation.js";
import type { WorkbookGridSheetSpec, WorkbookPrintMargins, WorkbookPrintSetup } from "./workbook-grid-spec.js";

/** Excel's Normal margins, in inches. */
const NORMAL_MARGINS = { top: 0.75, right: 0.7, bottom: 0.75, left: 0.7, header: 0.3, footer: 0.3 };

/** The paper codes SpreadsheetML stores. */
const PAPER_CODES: Readonly<Record<NonNullable<WorkbookPrintSetup["paperSize"]>, number>> = {
  letter: 1,
  tabloid: 3,
  legal: 5,
  a3: 8,
  a4: 9,
  a5: 11,
};

export function applyGridPrintSetup(sheet: Worksheet, spec: WorkbookGridSheetSpec): void {
  const setup = spec.printSetup ?? {};
  if (spec.printTitleRows !== undefined) sheet.pageSetup.printTitlesRow = spec.printTitleRows;
  if (setup.orientation !== undefined) sheet.pageSetup.orientation = setup.orientation;
  if (setup.paperSize !== undefined) sheet.pageSetup.paperSize = PAPER_CODES[setup.paperSize];
  if (setup.margins !== undefined) {
    sheet.pageSetup.margins = { ...NORMAL_MARGINS, ...validateMargins(setup.margins, spec.sheetName) };
  }
  if (setup.gridLines !== undefined) sheet.pageSetup.showGridLines = setup.gridLines;
  applyPageFit(sheet, setup, spec.printFitToWidth === true, spec.sheetName);
  applyHeaderFooter(sheet, setup);
}

function validateMargins(margins: WorkbookPrintMargins, sheetName: string): WorkbookPrintMargins {
  const validated: Partial<Record<keyof WorkbookPrintMargins, number>> = {};
  for (const key of ["top", "right", "bottom", "left", "header", "footer"] as const) {
    const value = margins[key];
    if (value !== undefined) {
      validated[key] = requireNonNegativeFinite(value, `Print margin "${key}" on sheet "${sheetName}"`);
    }
  }
  return validated;
}

function applyPageFit(sheet: Worksheet, setup: WorkbookPrintSetup, onePageWide: boolean, sheetName: string): void {
  const fitToWidth = setup.fitToWidth ?? (onePageWide ? 1 : undefined);
  if (fitToWidth === undefined && setup.fitToHeight === undefined) return;
  sheet.pageSetup.fitToPage = true;
  sheet.pageSetup.fitToWidth =
    fitToWidth === undefined
      ? 0
      : requireIntegerInRange(fitToWidth, 0, Number.MAX_SAFE_INTEGER, `fitToWidth on sheet "${sheetName}"`);
  sheet.pageSetup.fitToHeight =
    setup.fitToHeight === undefined
      ? 0
      : requireIntegerInRange(setup.fitToHeight, 0, Number.MAX_SAFE_INTEGER, `fitToHeight on sheet "${sheetName}"`);
}

function applyHeaderFooter(sheet: Worksheet, { header, footer }: WorkbookPrintSetup): void {
  if (header !== undefined) sheet.headerFooter.oddHeader = header;
  if (footer !== undefined) sheet.headerFooter.oddFooter = footer;
}
