import type { CellValue } from "exceljs";

/** Any cell value as trimmed text; blank cells read as an empty string. */
export function readCellText(value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return numberToDecimalString(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return dateToIsoText(value);
  return readStructuredCellText(value);
}

function readStructuredCellText(
  value: Exclude<CellValue, string | number | boolean | Date | null | undefined>,
): string {
  if ("richText" in value) {
    return value.richText
      .map((run) => run.text)
      .join("")
      .trim();
  }
  if ("error" in value) return value.error;
  if ("hyperlink" in value) return value.text.trim();
  // Formula and shared-formula cells: use the cached result.
  return readCellText(value.result);
}

/** Decimal text, never exponent notation, for any finite number Excel holds. */
function numberToDecimalString(value: number): string {
  const text = String(value);
  if (!text.includes("e") && !text.includes("E")) return text;
  if (Number.isInteger(value)) return BigInt(value).toString();
  return value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
}

/** Midnight-UTC dates read as date-only text; anything else keeps its time. */
function dateToIsoText(value: Date): string {
  if (Number.isNaN(value.getTime())) return "";
  const iso = value.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}
