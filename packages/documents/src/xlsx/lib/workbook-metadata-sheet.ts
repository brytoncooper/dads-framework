import type { Workbook } from "exceljs";

import { readCellText } from "./cell-text.js";
import type { WorkbookMetadata } from "./workbook-spec.js";

const DEFAULT_METADATA_SHEET_NAME = "_Workbook Metadata";
const MAX_SHEET_NAME_LENGTH = 31;

export type WorkbookWriteOptions = {
  /** The very-hidden sheet that stores `metadata`; defaults to `_Workbook Metadata`. */
  readonly metadataSheetName?: string;
};

export type WorkbookReadOptions = {
  /** The sheet to read metadata from first; defaults to `_Workbook Metadata`. */
  readonly metadataSheetName?: string;
  /** Sheets to try in order when that one is absent, such as names earlier releases wrote. */
  readonly fallbackMetadataSheetNames?: readonly string[];
};

/** The sheet name to write metadata under, or an error when Excel would refuse it. */
export function metadataSheetNameToWrite(options: WorkbookWriteOptions): string {
  return validSheetName(options.metadataSheetName ?? DEFAULT_METADATA_SHEET_NAME);
}

/** Every sheet name to look for metadata under, first match wins. */
export function metadataSheetNamesToRead(options: WorkbookReadOptions): readonly string[] {
  return [options.metadataSheetName ?? DEFAULT_METADATA_SHEET_NAME, ...(options.fallbackMetadataSheetNames ?? [])].map(
    validSheetName,
  );
}

export function writeMetadataSheet(workbook: Workbook, sheetName: string, metadata: WorkbookMetadata): void {
  const sheet = workbook.addWorksheet(sheetName, {
    state: "veryHidden",
  });
  const entries = [
    ["formatId", metadata.formatId],
    ["formatVersion", String(metadata.formatVersion)],
    ...Object.entries(metadata.values ?? {}),
  ];
  for (const [index, entry] of entries.entries()) {
    const rowNumber = index + 1;
    sheet.getCell(rowNumber, 1).value = entry[0];
    sheet.getCell(rowNumber, 2).value = entry[1];
  }
}

/** The first named sheet that exists is the only one read; sheets are never combined. */
export function readWorkbookMetadata(
  workbook: Workbook,
  sheetNames: readonly string[],
): Readonly<Record<string, string>> | null {
  const sheet = sheetNames.map((name) => workbook.getWorksheet(name)).find((found) => found !== undefined);
  if (sheet === undefined) return null;

  const metadata: Record<string, string> = {};
  sheet.eachRow((row) => {
    const key = readCellText(row.getCell(1).value);
    const metadataValue = readCellText(row.getCell(2).value);
    if (key === "") return;
    if (metadata[key] !== undefined) {
      throw new Error(`The workbook metadata names "${key}" twice.`);
    }
    metadata[key] = metadataValue;
  });
  return metadata;
}

function validSheetName(name: string): string {
  const problem = sheetNameProblem(name);
  if (problem !== undefined) throw new Error(`The metadata sheet name "${name}" ${problem}.`);
  return name;
}

function sheetNameProblem(name: string): string | undefined {
  if (name.trim() === "") return "is blank";
  if (name.length > MAX_SHEET_NAME_LENGTH) return `is longer than ${String(MAX_SHEET_NAME_LENGTH)} characters`;
  if (/[:\\/?*[\]]/.test(name)) return "contains one of : \\ / ? * [ ]";
  if (name.startsWith("'") || name.endsWith("'")) return "starts or ends with an apostrophe";
  if (name.toLowerCase() === "history") return "is reserved by Excel";
  return undefined;
}
