import { ValueType, Workbook, type Worksheet } from "exceljs";
import { describe, expect, it } from "vitest";

import { buildWorkbook } from "./build-workbook.js";
import { parseWorkbookContents } from "./parse-workbook.js";
import type { WorkbookGridCell, WorkbookGridSheetSpec } from "./workbook-grid-spec.js";

const countsSheet: WorkbookGridSheetSpec = {
  sheetName: "Counts",
  kind: "grid",
  columnWidths: [14, 28, 12],
  rowHeights: [{ row: 1, height: 30 }],
  cells: [
    { row: 1, column: 1, value: "North 2", style: { bold: true, fontSize: 14, fontColor: "FF336699" } },
    { row: 2, column: 1, value: "Code", style: { horizontal: "center", vertical: "middle", wrapText: true } },
    { row: 4, column: 1, value: "BH", style: { bold: true, fill: "ffeeeeee" } },
    { row: 4, column: 3, style: { fill: "FFEEEEEE" } },
    { row: 5, column: 3, value: 2, style: { numberFormat: "0.00" } },
    {
      row: 6,
      column: 3,
      value: { formula: "SUM(C5:C5)", result: 2 },
      style: { bold: true, ruledTopAndBottom: true, horizontal: "right" },
    },
    {
      row: 7,
      column: 3,
      value: { formula: 'IF(C6>1,"busy","quiet")', result: "busy" },
      style: {
        ruledTopAndBottom: true,
        borders: { bottom: { style: "double", color: "FFFF0000" }, left: { style: "medium" } },
      },
    },
  ],
  merges: ["A1:B1", "A2:A3"],
  frozen: { columns: 2, rows: 3 },
  filterHeaderRow: 3,
  printTitleRows: "1:3",
  printFitToWidth: true,
};

function gridOf(...cells: readonly WorkbookGridCell[]): WorkbookGridSheetSpec {
  return { sheetName: "Grid", kind: "grid", columnWidths: [10], cells };
}

async function readBack(spec: WorkbookGridSheetSpec): Promise<Worksheet> {
  const workbook = new Workbook();
  await workbook.xlsx.load(await buildWorkbook({ sheets: [spec] }));
  const sheet = workbook.getWorksheet(spec.sheetName);
  if (sheet === undefined) throw new Error(`${spec.sheetName} sheet missing`);
  return sheet;
}

describe("grid sheets", () => {
  it("writes values, formulas with their results, and empty styled cells", async () => {
    const sheet = await readBack(countsSheet);

    expect(sheet.getCell("A1").value).toBe("North 2");
    expect(sheet.getCell("C5").value).toBe(2);
    expect(sheet.getCell("C6").value).toEqual({ formula: "SUM(C5:C5)", result: 2 });
    expect(sheet.getCell("C7").value).toEqual({ formula: 'IF(C6>1,"busy","quiet")', result: "busy" });
    expect(sheet.getCell("C4").value).toBeNull();
    expect(sheet.getCell("C4").fill).toMatchObject({ pattern: "solid", fgColor: { argb: "FFEEEEEE" } });
  });

  it("applies fonts, fills, borders, alignment and number formats", async () => {
    const sheet = await readBack(countsSheet);

    expect(sheet.getCell("A1").font).toMatchObject({ bold: true, size: 14, color: { argb: "FF336699" } });
    expect(sheet.getCell("A2").alignment).toMatchObject({ horizontal: "center", vertical: "middle", wrapText: true });
    expect(sheet.getCell("A4").fill).toMatchObject({ fgColor: { argb: "FFEEEEEE" } });
    expect(sheet.getCell("C5").numFmt).toBe("0.00");
    expect(sheet.getCell("C6").alignment).toMatchObject({ horizontal: "right" });
    expect(sheet.getCell("C6").border).toEqual({
      top: { style: "thin", color: { argb: "FF000000" } },
      bottom: { style: "thin", color: { argb: "FF000000" } },
    });
    expect(sheet.getCell("C7").border).toEqual({
      top: { style: "thin", color: { argb: "FF000000" } },
      bottom: { style: "double", color: { argb: "FFFF0000" } },
      left: { style: "medium", color: { argb: "FF000000" } },
    });
  });

  it("merges ranges, sizes columns and rows, freezes the pane and filters", async () => {
    const sheet = await readBack(countsSheet);

    expect(sheet.getCell("B1").master.address).toBe("A1");
    expect(sheet.getCell("A3").master.address).toBe("A2");
    expect(sheet.getCell("C1").isMerged).toBe(false);
    expect(sheet.columns.map((column) => column.width)).toEqual([14, 28, 12]);
    expect(sheet.getRow(1).height).toBe(30);
    expect(sheet.views[0]).toMatchObject({ state: "frozen", xSplit: 2, ySplit: 3 });
    expect(sheet.autoFilter).toBe("A3:C7");
  });

  it("prints every column on one page width and repeats the title rows", async () => {
    const sheet = await readBack(countsSheet);

    expect(sheet.pageSetup).toMatchObject({ printTitlesRow: "1:3", fitToPage: true, fitToWidth: 1, fitToHeight: 0 });
  });

  it("writes the print setup", async () => {
    const sheet = await readBack({
      ...countsSheet,
      printSetup: {
        orientation: "landscape",
        paperSize: "letter",
        fitToWidth: 2,
        fitToHeight: 3,
        margins: { left: 0.25, right: 0.25 },
        header: "&LNorth && South",
        footer: "&CPage &P of &N",
        gridLines: true,
      },
    });

    expect(sheet.pageSetup).toMatchObject({
      orientation: "landscape",
      paperSize: 1,
      fitToPage: true,
      fitToWidth: 2,
      fitToHeight: 3,
      margins: { left: 0.25, right: 0.25, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 },
      showGridLines: true,
    });
    expect(sheet.headerFooter).toMatchObject({ oddHeader: "&LNorth && South", oddFooter: "&CPage &P of &N" });
  });

  it("leaves page scaling alone when no fit is asked for", async () => {
    const sheet = await readBack({ ...gridOf(), printSetup: { orientation: "landscape" } });

    expect(sheet.pageSetup.orientation).toBe("landscape");
    expect(sheet.pageSetup.fitToPage).not.toBe(true);
  });

  it("sits beside table sheets and metadata in one workbook", async () => {
    const built = await buildWorkbook({
      sheets: [
        countsSheet,
        { sheetName: "Orders", columns: [{ header: "Key", key: "key" }], exampleRows: [{ key: "O-1" }] },
      ],
      metadata: { formatId: "example.report", formatVersion: 1 },
    });

    await expect(parseWorkbookContents(built, ["Orders"])).resolves.toEqual({
      metadata: { formatId: "example.report", formatVersion: "1" },
      sheets: [{ sheetName: "Orders", rows: [{ rowNumber: 2, cells: { Key: "O-1" } }] }],
    });
  });
});

describe("formula safety", () => {
  const payloads = ['=HYPERLINK("https://example.test","open")', "+1+1", "-1+1", "@SUM(A1)"];

  it("stores formula-looking strings in grid cells as text", async () => {
    const sheet = await readBack(gridOf(...payloads.map((value, index) => ({ row: index + 1, column: 1, value }))));

    payloads.forEach((payload, index) => {
      const cell = sheet.getCell(index + 1, 1);
      expect(cell.type).toBe(ValueType.String);
      expect(cell.value).toBe(payload);
    });
  });

  it("stores formula-looking strings in table cells as text, whatever the column kind", async () => {
    const workbook = new Workbook();
    await workbook.xlsx.load(
      await buildWorkbook({
        sheets: [
          {
            sheetName: "Table",
            columns: [
              { header: "Plain", key: "plain" },
              { header: "Number", key: "number", cellKind: "number", numberFormat: "0.00" },
            ],
            exampleRows: payloads.map((payload) => ({ plain: payload, number: payload })),
          },
        ],
      }),
    );
    const sheet = workbook.getWorksheet("Table");

    payloads.forEach((payload, index) => {
      expect(sheet?.getCell(index + 2, 1).type).toBe(ValueType.String);
      expect(sheet?.getCell(index + 2, 1).value).toBe(payload);
      expect(sheet?.getCell(index + 2, 2).type).toBe(ValueType.String);
    });
  });

  it.each(["", "  ", "=SUM(A1:A2)"])("rejects the formula %j", async (formula) => {
    const spec = gridOf({ row: 1, column: 1, value: { formula, result: 0 } });
    await expect(readBack(spec)).rejects.toThrow("The formula in cell A1");
  });
});

describe("grid cells Excel cannot store", () => {
  it.each([
    { row: 0, column: 1 },
    { row: 1, column: 0 },
    { row: 1.5, column: 1 },
    { row: 1_048_577, column: 1 },
    { row: 1, column: 16_385 },
  ])("rejects the position $row, $column", async (position) => {
    await expect(readBack(gridOf({ ...position, value: "x" }))).rejects.toThrow("both count from 1");
  });

  it.each([NaN, Infinity, { formula: "1/0", result: NaN }])("rejects the number %j", async (value) => {
    await expect(readBack(gridOf({ row: 1, column: 1, value }))).rejects.toThrow("Excel cannot store");
  });

  it.each([{ fill: "#EEEEEE" }, { fontColor: "red" }, { borders: { top: { style: "thin", color: "FFF" } } } as const])(
    "rejects the color in %j",
    async (style) => {
      await expect(readBack(gridOf({ row: 1, column: 1, style }))).rejects.toThrow("is not ARGB hex");
    },
  );

  it.each(["B2:A1", "A5:A1", "C1:A1", "A0:B1", "A-1:B1", "not-a-range", "", "A1", "A1:A1", "A1:A1048577", "A1:XFE1"])(
    "rejects invalid merge range %j",
    async (range) => {
      await expect(readBack({ ...gridOf(), merges: [range] })).rejects.toThrow(/Merge range|Invalid merge range/);
    },
  );

  it("accepts and uppercases valid lowercase merge ranges", async () => {
    const sheet = await readBack({ ...gridOf(), merges: ["a1:b2"] });
    expect(sheet.model.merges).toContain("A1:B2");
  });

  it.each([
    ["non-finite column width", { columnWidths: [Infinity] }],
    ["zero column width", { columnWidths: [0] }],
    ["negative column width", { columnWidths: [-5] }],
    ["NaN column width", { columnWidths: [NaN] }],
    ["zero row height row", { rowHeights: [{ row: 0, height: 20 }] }],
    ["fractional row height row", { rowHeights: [{ row: 1.5, height: 20 }] }],
    ["zero row height", { rowHeights: [{ row: 1, height: 0 }] }],
    ["negative row height", { rowHeights: [{ row: 1, height: -5 }] }],
    ["non-finite row height", { rowHeights: [{ row: 1, height: Infinity }] }],
    ["negative frozen columns", { frozen: { columns: -1, rows: 0 } }],
    ["fractional frozen columns", { frozen: { columns: 1.5, rows: 0 } }],
    ["negative frozen rows", { frozen: { columns: 0, rows: -1 } }],
    ["zero filterHeaderRow", { filterHeaderRow: 0 }],
    ["fractional filterHeaderRow", { filterHeaderRow: 1.5 }],
    ["filterHeaderRow with no columns", { columnWidths: [], filterHeaderRow: 1 }],
    ["non-finite fontSize", { cells: [{ row: 1, column: 1, value: "x", style: { fontSize: Infinity } }] }],
    ["zero fontSize", { cells: [{ row: 1, column: 1, value: "x", style: { fontSize: 0 } }] }],
    ["negative fontSize", { cells: [{ row: 1, column: 1, value: "x", style: { fontSize: -5 } }] }],
    ["NaN margin", { printSetup: { margins: { left: NaN } } }],
    ["Infinity margin", { printSetup: { margins: { top: Infinity } } }],
    ["negative margin", { printSetup: { margins: { bottom: -1 } } }],
    ["NaN fitToWidth", { printSetup: { fitToWidth: NaN } }],
    ["fractional fitToWidth", { printSetup: { fitToWidth: 1.5 } }],
    ["negative fitToHeight", { printSetup: { fitToHeight: -1 } }],
  ] as const)("rejects %s", async (_label, override) => {
    await expect(readBack({ ...gridOf(), ...override })).rejects.toThrow();
  });
});
