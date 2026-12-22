/** One edge of a grid cell. The color is ARGB hex and defaults to black. */
export type WorkbookGridBorder = {
  readonly style: "hair" | "thin" | "medium" | "thick" | "dashed" | "dotted" | "double";
  readonly color?: string;
};

/** How one positioned cell reads. Colors are ARGB hex (`FFEEEEEE`). */
export type WorkbookGridCellStyle = {
  readonly bold?: boolean;
  /** Font size in points; Excel's default when absent. */
  readonly fontSize?: number;
  readonly fontColor?: string;
  readonly fill?: string;
  /** A thin black rule above and below the cell. */
  readonly ruledTopAndBottom?: boolean;
  /** Individual edges; a named edge wins over `ruledTopAndBottom`. */
  readonly borders?: {
    readonly top?: WorkbookGridBorder;
    readonly right?: WorkbookGridBorder;
    readonly bottom?: WorkbookGridBorder;
    readonly left?: WorkbookGridBorder;
  };
  readonly horizontal?: "left" | "center" | "right";
  readonly vertical?: "top" | "middle" | "bottom";
  readonly wrapText?: boolean;
  /** An Excel number format, such as `0`. */
  readonly numberFormat?: string;
};

/**
 * A formula with the result Excel shows before it recalculates. This is the
 * only way to write a formula: a string value is always stored as text.
 */
export type WorkbookGridFormula = {
  /** Formula text without a leading `=`, such as `SUM(C5:C9)`. */
  readonly formula: string;
  readonly result: number | string;
};

/** One cell at a 1-based row and column; no value leaves it empty but styled. */
export type WorkbookGridCell = {
  readonly row: number;
  readonly column: number;
  readonly value?: string | number | WorkbookGridFormula;
  readonly style?: WorkbookGridCellStyle;
};

/** Page margins in inches; an absent side keeps Excel's Normal margin. */
export type WorkbookPrintMargins = {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
  readonly header?: number;
  readonly footer?: number;
};

export type WorkbookPrintSetup = {
  readonly orientation?: "portrait" | "landscape";
  readonly paperSize?: "letter" | "tabloid" | "legal" | "a3" | "a4" | "a5";
  /**
   * Scale the sheet to this many pages across or down. `0`, or leaving out
   * one of the pair, lets that direction run to as many pages as it needs.
   */
  readonly fitToWidth?: number;
  readonly fitToHeight?: number;
  readonly margins?: WorkbookPrintMargins;
  /**
   * Excel header and footer text, including its codes: `&L`, `&C` and `&R`
   * start a section and `&P` is the page number. Write a literal `&` as `&&`.
   */
  readonly header?: string;
  readonly footer?: string;
  /** Print the lines between cells. */
  readonly gridLines?: boolean;
};

/**
 * A sheet laid out cell by cell, for a report whose shape is not one header
 * row over data rows: headings, merged cells, formulas and styled bands.
 */
export type WorkbookGridSheetSpec = {
  readonly sheetName: string;
  readonly kind: "grid";
  /** Column widths in characters, from column A. */
  readonly columnWidths: readonly number[];
  /** Heights in points for the 1-based rows that need one. */
  readonly rowHeights?: readonly { readonly row: number; readonly height: number }[];
  readonly cells: readonly WorkbookGridCell[];
  /** Merged ranges in A1 notation, such as `A5:A6`; each keeps its top-left cell's value and style. */
  readonly merges?: readonly string[];
  /** Columns and rows that stay in view while scrolling. */
  readonly frozen?: { readonly columns: number; readonly rows: number };
  /** The 1-based header row for Excel filters over the rows beneath it, across `columnWidths`. */
  readonly filterHeaderRow?: number;
  /** Rows repeated at the top of every printed page, such as `1:6`. */
  readonly printTitleRows?: string;
  /** Print every column on one page width; short for `printSetup: { fitToWidth: 1 }`. */
  readonly printFitToWidth?: boolean;
  readonly printSetup?: WorkbookPrintSetup;
};
