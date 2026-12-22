import { encodeFilterParam } from "../lib/filter-param.js";
import { toTimestampText } from "../lib/format.js";

/** Days an export covers, both ends included, as `YYYY-MM-DD`. */
export type DataTableExportDateRange = {
  /** The date column the range narrows, as the list's `filters` names it. */
  readonly columnId: string;
  readonly from: string;
  readonly to: string;
};

/** What the export dialog asks the caller's `loadRows` for. */
export type DataTableExportRequest = {
  /** Present only when the table offers a date range and one was picked. */
  readonly dateRange?: DataTableExportDateRange;
};

/** The `filters` grammar's clause separator (`lib/filter-param.ts`). */
const FILTER_SEPARATOR = "*";

/**
 * How a list's API reads the date its column filter is sent, so the export
 * range is spelled the way that column's own header date filter is.
 *
 * - `instants`: epoch milliseconds, first day at 00:00:00.000 local through the
 *   last day at 23:59:59.999 local. For columns the API compares as moments,
 *   such as a created or updated time.
 * - `calendar-days`: the picked days as plain `YYYY-MM-DD`. For columns the API
 *   reads as a calendar day, such as a due date. Sending instants there shifts
 *   both ends a day back for readers east of UTC.
 */
export type ExportDateRangeEncoding = "instants" | "calendar-days";

/**
 * A list's compact `filters` param with the export's date range added as one
 * more clause, so the export reads the table's filters AND the range. The
 * existing clauses are kept exactly as written; no range returns `filters`
 * unchanged.
 *
 * The clause is spelled exactly like the column header's date range filter for
 * the list's `encoding`, and both ends are included, so a one-day range covers
 * that whole day and export and table agree on which rows a range covers, time
 * zone included. The list must join its filters with `and` (the default) for
 * the range to narrow rather than widen.
 */
export function withExportDateRange(
  filters: string | undefined,
  range: DataTableExportDateRange | undefined,
  encoding: ExportDateRangeEncoding = "instants",
): string | undefined {
  if (range === undefined) return filters;

  const bounds = exportDateRangeBounds(range);
  if (bounds === undefined) return filters;

  const clause = encodeFilterParam([
    {
      id: range.columnId,
      operator: "isBetween",
      value:
        encoding === "calendar-days"
          ? [range.from, range.to]
          : [toTimestampText(bounds.from), toTimestampText(bounds.to)],
    },
  ]);
  if (clause === undefined) return filters;
  if (filters === undefined || filters === "") return clause;
  return `${filters}${FILTER_SEPARATOR}${clause}`;
}

/**
 * The instants a picked day range covers: the first day at 00:00:00.000 local
 * through the last day at 23:59:59.999 local, the same bounds the column
 * header's date filter uses. Lists with their own from/to params send these
 * (`.toISOString()`). A day that does not parse reads as no range.
 */
export function exportDateRangeBounds(range: {
  readonly from: string;
  readonly to: string;
}): { readonly from: Date; readonly to: Date } | undefined {
  const from = fromCalendarDay(range.from);
  const lastDay = fromCalendarDay(range.to);
  if (from === undefined || lastDay === undefined) return undefined;

  const to = new Date(lastDay.getTime());
  to.setHours(23, 59, 59, 999);
  return { from, to };
}

const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A `YYYY-MM-DD` day as the local-midnight `Date` the date picker hands out
 * for it. Anything else reads as no date.
 */
export function fromCalendarDay(day: string): Date | undefined {
  const match = CALENDAR_DAY.exec(day);
  if (match === null) return undefined;
  const [, year, month, date] = match;
  return new Date(Number(year), Number(month) - 1, Number(date));
}

/** The reader's local calendar day a `Date` falls on, as `YYYY-MM-DD`. */
export function toCalendarDay(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

/** Days a required range starts on: the last 30, today included. */
const DEFAULT_RANGE_DAYS = 30;

/** The last 30 days, today included, in the reader's calendar. */
export function lastThirtyDays(now: Date = new Date()): {
  readonly from: Date;
  readonly to: Date;
} {
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (DEFAULT_RANGE_DAYS - 1));
  return { from, to };
}
