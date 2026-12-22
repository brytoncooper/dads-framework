import type { Border, Borders, Cell } from "exceljs";

import { requirePositiveFinite } from "./grid-validation.js";
import type { WorkbookGridBorder, WorkbookGridCellStyle } from "./workbook-grid-spec.js";

const BLACK = "FF000000";
const THIN_RULE: WorkbookGridBorder = { style: "thin" };

export function applyGridCellStyle(cell: Cell, style: WorkbookGridCellStyle): void {
  applyFont(cell, style);
  if (style.fill !== undefined) {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: argbColor(style.fill) };
  }
  applyBorders(cell, style);
  applyAlignment(cell, style);
  if (style.numberFormat !== undefined) cell.numFmt = style.numberFormat;
}

function applyFont(cell: Cell, { bold, fontSize, fontColor }: WorkbookGridCellStyle): void {
  if (bold !== true && fontSize === undefined && fontColor === undefined) return;
  cell.font = {
    ...(bold === true ? { bold } : {}),
    ...(fontSize === undefined ? {} : { size: requirePositiveFinite(fontSize, `Font size in cell ${cell.address}`) }),
    ...(fontColor === undefined ? {} : { color: argbColor(fontColor) }),
  };
}

function applyBorders(cell: Cell, style: WorkbookGridCellStyle): void {
  const edges = {
    ...(style.ruledTopAndBottom === true ? { top: THIN_RULE, bottom: THIN_RULE } : {}),
    ...style.borders,
  };
  const borders: Partial<Borders> = {
    ...(edges.top === undefined ? {} : { top: excelBorder(edges.top) }),
    ...(edges.right === undefined ? {} : { right: excelBorder(edges.right) }),
    ...(edges.bottom === undefined ? {} : { bottom: excelBorder(edges.bottom) }),
    ...(edges.left === undefined ? {} : { left: excelBorder(edges.left) }),
  };
  if (Object.keys(borders).length > 0) cell.border = borders;
}

function excelBorder(border: WorkbookGridBorder): Border {
  return { style: border.style, color: argbColor(border.color ?? BLACK) };
}

function applyAlignment(cell: Cell, { horizontal, vertical, wrapText }: WorkbookGridCellStyle): void {
  if (horizontal === undefined && vertical === undefined && wrapText !== true) return;
  cell.alignment = {
    ...(horizontal === undefined ? {} : { horizontal }),
    ...(vertical === undefined ? {} : { vertical }),
    ...(wrapText === true ? { wrapText } : {}),
  };
}

/** Excel offers to repair a file whose colors are not eight hex digits, so refuse to write one. */
function argbColor(color: string): { argb: string } {
  if (!/^[0-9a-f]{8}$/i.test(color)) {
    throw new Error(`The color "${color}" is not ARGB hex, such as "FFEEEEEE".`);
  }
  return { argb: color.toUpperCase() };
}
