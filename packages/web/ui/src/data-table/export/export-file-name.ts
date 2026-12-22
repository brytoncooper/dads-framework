import { toCalendarDay } from "./export-date-range.js";

/** The file an export writes: comma-separated text, or an Excel workbook. */
export type DataTableExportFormat = "csv" | "xlsx";

/**
 * The downloaded file's name: the caller's base name, the reader's local day,
 * and the format's extension, such as `orders-2026-11-30.csv`.
 */
export function exportFileName(baseName: string, format: DataTableExportFormat, now: Date = new Date()): string {
  return `${baseName}-${toCalendarDay(now)}.${format}`;
}
