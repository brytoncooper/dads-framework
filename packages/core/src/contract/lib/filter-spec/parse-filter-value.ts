import { z } from "zod";

import type { FilterRangeValue } from "./filter-clauses.js";
import type { FilterOperator } from "./filter-operators.js";

/** A value read off the wire, or the message that says why it was refused. */
export type Parsed<TValue> =
  { readonly ok: true; readonly value: TValue } | { readonly ok: false; readonly message: string };

type RawValue = string | readonly string[];
type ParseOne<TValue> = (raw: string) => TValue | undefined;

export function parseSingleValue<TValue>(
  field: string,
  operator: FilterOperator,
  raw: RawValue,
  parse: ParseOne<TValue>,
): Parsed<TValue> {
  if (typeof raw !== "string") {
    return { ok: false, message: `Operator "${operator}" for "${field}" expects a single value` };
  }
  const value = parse(raw);
  if (value === undefined) return { ok: false, message: `Invalid value "${raw}" for field "${field}"` };
  return { ok: true, value };
}

export function parseValueList<TValue>(
  field: string,
  raw: RawValue,
  parse: ParseOne<TValue>,
): Parsed<readonly TValue[]> {
  const values: TValue[] = [];
  for (const item of itemsOf(raw)) {
    const value = parse(item);
    if (value === undefined) return { ok: false, message: `Invalid value "${item}" for field "${field}"` };
    values.push(value);
  }
  if (values.length === 0) return { ok: false, message: `At least one value is required for "${field}"` };
  return { ok: true, value: values };
}

/** Reads `from,to`; either side may be empty, but not both. */
export function parseRange<TValue>(
  field: string,
  raw: RawValue,
  parse: ParseOne<TValue>,
): Parsed<FilterRangeValue<TValue>> {
  const items = itemsOf(raw);
  if (items.length > 2) {
    return { ok: false, message: `Range filter for "${field}" accepts at most two bounds` };
  }
  const [rawFrom = "", rawTo = ""] = items;
  const from = parseBound(field, "start", rawFrom, parse);
  if (!from.ok) return from;
  const to = parseBound(field, "end", rawTo, parse);
  if (!to.ok) return to;
  if (from.value === undefined && to.value === undefined) {
    return { ok: false, message: `Range filter for "${field}" requires at least one bound` };
  }
  return {
    ok: true,
    value: {
      ...(from.value === undefined ? {} : { from: from.value }),
      ...(to.value === undefined ? {} : { to: to.value }),
    },
  };
}

/** One side of a range: open when nothing was written for it. */
function parseBound<TValue>(
  field: string,
  side: "start" | "end",
  raw: string,
  parse: ParseOne<TValue>,
): Parsed<TValue | undefined> {
  if (raw === "") return { ok: true, value: undefined };
  const value = parse(raw);
  if (value === undefined) return { ok: false, message: `Invalid range ${side} "${raw}" for field "${field}"` };
  return { ok: true, value };
}

export function parseNumber(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseBoolean(raw: string): boolean | undefined {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
}

/**
 * Reads epoch milliseconds, an ISO datetime with an offset, or an ISO day,
 * which means midnight UTC.
 */
export function parseDate(raw: string): Date | undefined {
  const trimmed = raw.trim();
  if (/^-?\d+$/.test(trimmed)) {
    const milliseconds = Number(trimmed);
    return Number.isSafeInteger(milliseconds) ? validDate(milliseconds) : undefined;
  }
  if (z.iso.datetime({ offset: true }).safeParse(trimmed).success) return validDate(trimmed);
  if (z.iso.date().safeParse(trimmed).success) return validDate(`${trimmed}T00:00:00.000Z`);
  return undefined;
}

function validDate(value: string | number): Date | undefined {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function itemsOf(raw: RawValue): readonly string[] {
  return typeof raw === "string" ? [raw] : raw;
}
