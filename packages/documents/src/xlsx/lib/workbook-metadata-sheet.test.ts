import { Workbook } from "exceljs";
import { describe, expect, it } from "vitest";

import { buildWorkbook } from "./build-workbook.js";
import { parseWorkbookContents } from "./parse-workbook.js";
import { xlsxWorkbookCodec } from "./workbook-codec.js";
import type { WorkbookSpec } from "./workbook-spec.js";

const spec: WorkbookSpec = {
  sheets: [{ sheetName: "Orders", columns: [{ header: "Order Key", key: "orderKey" }] }],
  metadata: { formatId: "example.orders", formatVersion: 2, values: { tenant: "t-1" } },
};
const writtenMetadata = { formatId: "example.orders", formatVersion: "2", tenant: "t-1" };

async function loaded(data: ArrayBuffer): Promise<Workbook> {
  const workbook = new Workbook();
  await workbook.xlsx.load(data);
  return workbook;
}

/** A workbook holding one metadata sheet per name, each recording its own name. */
async function workbookWithMetadataSheets(...sheetNames: readonly string[]): Promise<ArrayBuffer> {
  const workbook = new Workbook();
  workbook.addWorksheet("Orders");
  for (const sheetName of sheetNames) {
    workbook.addWorksheet(sheetName, { state: "veryHidden" }).addRow(["source", sheetName]);
  }
  return workbook.xlsx.writeBuffer();
}

describe("workbook metadata sheet names", () => {
  it("writes and reads the default sheet when no name is given", async () => {
    const built = await buildWorkbook(spec);

    expect((await loaded(built)).getWorksheet("_Workbook Metadata")?.state).toBe("veryHidden");
    expect((await parseWorkbookContents(built, [])).metadata).toEqual(writtenMetadata);
  });

  it("round-trips a custom sheet name and leaves the default one out", async () => {
    const options = { metadataSheetName: "_App Metadata" };
    const built = await xlsxWorkbookCodec.build(spec, options);

    const workbook = await loaded(built);
    expect(workbook.getWorksheet("_App Metadata")?.state).toBe("veryHidden");
    expect(workbook.getWorksheet("_Workbook Metadata")).toBeUndefined();
    expect((await xlsxWorkbookCodec.read(built, [], options)).metadata).toEqual(writtenMetadata);
    expect((await xlsxWorkbookCodec.read(built, [])).metadata).toBeNull();
  });

  it("reads the primary sheet even when a fallback sheet comes first in the workbook", async () => {
    const data = await workbookWithMetadataSheets("_Legacy Metadata", "_App Metadata");

    const parsed = await parseWorkbookContents(data, [], {
      metadataSheetName: "_App Metadata",
      fallbackMetadataSheetNames: ["_Legacy Metadata"],
    });
    expect(parsed.metadata).toEqual({ source: "_App Metadata" });
  });

  it("tries fallback sheets in the order given when the primary is absent", async () => {
    const data = await workbookWithMetadataSheets("_Older Metadata", "_Legacy Metadata");

    const parsed = await parseWorkbookContents(data, [], {
      fallbackMetadataSheetNames: ["_Missing Metadata", "_Legacy Metadata", "_Older Metadata"],
    });
    expect(parsed.metadata).toEqual({ source: "_Legacy Metadata" });
  });

  it("reads null when neither the primary nor a fallback is present", async () => {
    const data = await workbookWithMetadataSheets("_Unrelated Metadata");

    const parsed = await parseWorkbookContents(data, [], { fallbackMetadataSheetNames: ["_Legacy Metadata"] });
    expect(parsed.metadata).toBeNull();
  });

  it.each([
    ["", "is blank"],
    ["   ", "is blank"],
    ["m".repeat(32), "is longer than 31 characters"],
    ...[":", "\\", "/", "?", "*", "[", "]"].map((character) => [`Meta${character}data`, "contains one of"]),
    ["'Metadata", "starts or ends with an apostrophe"],
    ["Metadata'", "starts or ends with an apostrophe"],
    ["History", "is reserved by Excel"],
  ])("rejects the sheet name %j on write and on read", async (name, problem) => {
    const data = await workbookWithMetadataSheets();

    await expect(buildWorkbook(spec, { metadataSheetName: name })).rejects.toThrow(problem);
    await expect(parseWorkbookContents(data, [], { metadataSheetName: name })).rejects.toThrow(problem);
    await expect(parseWorkbookContents(data, [], { fallbackMetadataSheetNames: [name] })).rejects.toThrow(problem);
  });

  it("accepts a sheet name of exactly 31 characters", async () => {
    const options = { metadataSheetName: "m".repeat(31) };
    const built = await buildWorkbook(spec, options);
    expect((await parseWorkbookContents(built, [], options)).metadata).toEqual(writtenMetadata);
  });

  it("refuses a metadata sheet name that a visible sheet already uses", async () => {
    await expect(buildWorkbook(spec, { metadataSheetName: "orders" })).rejects.toThrow("already exists");
  });
});
