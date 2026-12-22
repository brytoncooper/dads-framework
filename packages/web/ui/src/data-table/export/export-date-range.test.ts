import { describe, expect, it } from "vitest";

import { toUrlFilters } from "../lib/column-filters.js";
import type { FilterOperator, FilterVariant } from "../lib/data-table-types.js";
import { decodeFilterParam, encodeFilterParam } from "../lib/filter-param.js";
import { toTimestampText } from "../lib/format.js";
import {
  exportDateRangeBounds,
  fromCalendarDay,
  lastThirtyDays,
  toCalendarDay,
  withExportDateRange,
} from "./export-date-range.js";

const RANGE = { columnId: "createdAt", from: "2026-11-01", to: "2026-11-30" };

const NOV_1 = new Date(2026, 10, 1);
const NOV_30_END = new Date(2026, 10, 30, 23, 59, 59, 999);

describe("withExportDateRange", () => {
  it("returns the filters unchanged without a range", () => {
    expect(withExportDateRange("status.OPEN", undefined)).toBe("status.OPEN");
    expect(withExportDateRange(undefined, undefined)).toBeUndefined();
  });

  it("is the range alone when the table has no filters", () => {
    const filters = withExportDateRange(undefined, RANGE);

    expect(decodeFilterParam(filters ?? "")).toEqual([
      {
        id: "createdAt",
        operator: "isBetween",
        value: [toTimestampText(NOV_1), toTimestampText(NOV_30_END)],
      },
    ]);
    expect(withExportDateRange("", RANGE)).toBe(filters);
  });

  it("appends one clause and keeps the existing ones exactly as written", () => {
    const existing = "status.OPEN,CLOSED*name.north\\,mill";

    const filters = withExportDateRange(existing, RANGE) ?? "";

    expect(filters.startsWith(`${existing}*`)).toBe(true);
    expect(decodeFilterParam(filters)).toEqual([
      ...decodeFilterParam(existing),
      {
        id: "createdAt",
        operator: "isBetween",
        value: [toTimestampText(NOV_1), toTimestampText(NOV_30_END)],
      },
    ]);
  });

  it("spells the range the way the header date filter does", () => {
    // DataTableDateFilter stores a picked range as the first day's start and
    // the last day's end timestamps. A column with an operator allowlist writes `isBetween` out;
    // one without leaves it off, and the server reads a bare list as
    // `isBetween` (contract-kit filter-spec parseOrderedClause).
    const headerClause = encodeFilterParam(
      toUrlFilters<{ createdAt: string }>(
        [
          {
            id: "createdAt",
            variant: "dateRange",
            operator: "isBetween",
            filterId: "createdAt",
            value: [toTimestampText(NOV_1), toTimestampText(NOV_30_END)],
          },
        ],
        new Map<string, FilterVariant>([["createdAt", "dateRange"]]),
        new Map<string, readonly FilterOperator[]>([["createdAt", ["isBetween"]]]),
      ),
    );

    expect(withExportDateRange(undefined, RANGE)).toBe(headerClause);
  });
});

describe("withExportDateRange as calendar days", () => {
  /**
   * The UTC calendar day a server reads one filter value as: an epoch
   * millisecond instant is that moment's UTC day, a plain `YYYY-MM-DD` is
   * that day.
   */
  function serverDay(value: string): string {
    const moment = /^\d+$/.test(value) ? new Date(Number(value)) : new Date(value);
    return moment.toISOString().slice(0, 10);
  }

  function valuesOf(filters: string | undefined): string[] {
    const [clause] = decodeFilterParam(filters ?? "");
    return Array.isArray(clause?.value) ? clause.value : [];
  }

  it("sends the picked days as plain YYYY-MM-DD, with isBetween", () => {
    const filters = withExportDateRange(undefined, RANGE, "calendar-days");

    expect(decodeFilterParam(filters ?? "")).toEqual([
      {
        id: "createdAt",
        operator: "isBetween",
        value: ["2026-11-01", "2026-11-30"],
      },
    ]);
  });

  it("appends to the existing clauses like the instants spelling does", () => {
    const existing = "status.OPEN";

    expect(withExportDateRange(existing, RANGE, "calendar-days")).toBe(
      `${existing}*createdAt.isBetween.2026-11-01,2026-11-30`,
    );
  });

  it("covers the picked days for a server reading the UTC calendar day, in any reader zone", () => {
    // East of UTC the picker's local midnight is the evening before in UTC:
    // 2026-11-01 00:00 at UTC+1 is 2026-10-31T23:00:00.000Z. Instants would
    // read as the 31st; the plain days are the same everywhere.
    const eastOfUtcMidnight = new Date("2026-10-31T23:00:00.000Z");
    expect(serverDay(String(eastOfUtcMidnight.getTime()))).toBe("2026-10-31");

    expect(valuesOf(withExportDateRange(undefined, RANGE, "calendar-days")).map(serverDay)).toEqual([
      "2026-11-01",
      "2026-11-30",
    ]);
  });

  it("keeps a one-day range as that day on both ends", () => {
    const oneDay = {
      columnId: "openedAt",
      from: "2026-11-30",
      to: "2026-11-30",
    };

    expect(valuesOf(withExportDateRange(undefined, oneDay, "calendar-days"))).toEqual(["2026-11-30", "2026-11-30"]);
  });

  it("leaves filters unchanged when a day does not parse", () => {
    expect(
      withExportDateRange("status.OPEN", { columnId: "createdAt", from: "bad", to: "2026-11-30" }, "calendar-days"),
    ).toBe("status.OPEN");
  });

  it("is the instants spelling when no encoding is named", () => {
    expect(withExportDateRange(undefined, RANGE)).toBe(withExportDateRange(undefined, RANGE, "instants"));
    expect(withExportDateRange(undefined, RANGE, "instants")).not.toBe(
      withExportDateRange(undefined, RANGE, "calendar-days"),
    );
  });
});

describe("withExportDateRange bounds", () => {
  function boundsOf(range: { from: string; to: string }): [number, number] {
    const filters = withExportDateRange(undefined, {
      columnId: "createdAt",
      ...range,
    });
    const [clause] = decodeFilterParam(filters ?? "");
    const value = clause?.value;
    if (!Array.isArray(value)) return [Number.NaN, Number.NaN];
    return [Number(value[0]), Number(value[1])];
  }

  it("ends the range at the end of the last picked day", () => {
    const [, upper] = boundsOf({ from: "2026-11-01", to: "2026-11-30" });

    expect(upper).toBeGreaterThanOrEqual(new Date(2026, 10, 30, 15, 0).getTime());
    expect(upper).toBe(new Date(2026, 10, 30, 23, 59, 59, 999).getTime());
  });

  it("covers the whole day for a one-day range", () => {
    const [lower, upper] = boundsOf({ from: "2026-11-30", to: "2026-11-30" });
    const rowTime = new Date(2026, 10, 30, 15, 0).getTime();

    expect(lower).toBe(new Date(2026, 10, 30, 0, 0, 0, 0).getTime());
    expect(upper).toBe(new Date(2026, 10, 30, 23, 59, 59, 999).getTime());
    expect(rowTime >= lower && rowTime <= upper).toBe(true);
  });
});

describe("exportDateRangeBounds", () => {
  it("runs from the first day's start to the last day's end, local", () => {
    expect(exportDateRangeBounds({ from: "2026-11-01", to: "2026-11-30" })).toEqual({ from: NOV_1, to: NOV_30_END });
  });

  it("is undefined when either day does not parse", () => {
    expect(exportDateRangeBounds({ from: "nope", to: "2026-11-30" })).toBeUndefined();
    expect(exportDateRangeBounds({ from: "2026-11-01", to: "2026-13" })).toBeUndefined();
  });

  it("leaves filters unchanged when a day does not parse", () => {
    expect(
      withExportDateRange("status.OPEN", {
        columnId: "createdAt",
        from: "bad",
        to: "2026-11-30",
      }),
    ).toBe("status.OPEN");
  });
});

describe("calendar days", () => {
  it("round-trips a day through the picker's local-midnight Date", () => {
    expect(fromCalendarDay("2026-03-08")).toEqual(new Date(2026, 2, 8));
    expect(toCalendarDay(new Date(2026, 2, 8, 23, 59))).toBe("2026-03-08");
    expect(fromCalendarDay("not a day")).toBeUndefined();
  });

  it("starts a required range on the last 30 days, today included", () => {
    const { from, to } = lastThirtyDays(new Date(2026, 10, 30, 15, 45));

    expect(toCalendarDay(from)).toBe("2026-11-01");
    expect(toCalendarDay(to)).toBe("2026-11-30");
  });
});
