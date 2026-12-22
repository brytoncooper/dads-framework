import { Workbook, type Worksheet } from "exceljs";
import { describe, expect, it } from "vitest";

import { buildWorkbook } from "./build-workbook.js";
import { parseWorkbookRows } from "./parse-workbook.js";
import type { WorkbookColumn, WorkbookSpec } from "./workbook-spec.js";

function specOf(column: Omit<WorkbookColumn, "key" | "header">, ...values: readonly string[]): WorkbookSpec {
  return {
    sheets: [
      {
        sheetName: "Weights",
        columns: [{ header: "Weight", key: "weight", ...column }],
        exampleRows: values.map((weight) => ({ weight })),
      },
    ],
  };
}

async function readBack(spec: WorkbookSpec): Promise<Worksheet> {
  const workbook = new Workbook();
  await workbook.xlsx.load(await buildWorkbook(spec));
  const sheet = workbook.getWorksheet("Weights");
  if (sheet === undefined) throw new Error("Weights sheet missing");
  return sheet;
}

describe("column number formats", () => {
  it("formats every data cell of a number column and keeps the exact number", async () => {
    const spec = specOf({ cellKind: "number", numberFormat: "0.000" }, "3.5", "12.3455");
    const sheet = await readBack(spec);

    expect(sheet.getCell("A2").value).toBe(3.5);
    expect(sheet.getCell("A2").numFmt).toBe("0.000");
    expect(sheet.getCell("A3").value).toBe(12.3455);
    expect(sheet.getCell("A3").numFmt).toBe("0.000");
    expect(sheet.getColumn(1).numFmt).toBe("0.000");
    const rows = await parseWorkbookRows(await buildWorkbook(spec), "Weights");
    expect(rows.map((row) => row.cells["Weight"])).toEqual(["3.5", "12.3455"]);
  });

  it("writes numbers for a formatted column that names no cell kind", async () => {
    const sheet = await readBack(specOf({ numberFormat: "#,##0" }, "44000"));

    expect(sheet.getCell("A2").value).toBe(44000);
    expect(sheet.getCell("A2").numFmt).toBe("#,##0");
  });

  it("replaces the default date format and keeps the date", async () => {
    const sheet = await readBack(specOf({ cellKind: "date", numberFormat: "d mmm yyyy" }, "2026-09-15"));

    expect(sheet.getCell("A2").value).toEqual(new Date(Date.UTC(2026, 8, 15)));
    expect(sheet.getCell("A2").numFmt).toBe("d mmm yyyy");
    expect(sheet.getCell("A2").dataValidation.type).toBe("date");
  });

  it("leaves a number column without a format in Excel's general format", async () => {
    const sheet = await readBack(specOf({ cellKind: "number" }, "3.5"));

    expect(sheet.getCell("A2").value).toBe(3.5);
    expect(sheet.getCell("A2").numFmt).toBeUndefined();
  });
});
