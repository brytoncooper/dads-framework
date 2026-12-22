/** Reads a written filter as the operand its field kind takes. */
import type { BooleanOperand, ChoiceOperand, OrderedOperand, TextOperand } from "./filter-clauses.js";
import type { FilterOperator } from "./filter-operators.js";
import type { RawWireFilter } from "./filter-wire.js";
import { parseRange, parseSingleValue, parseValueList, type Parsed } from "./parse-filter-value.js";

type ParseOne<TValue> = (raw: string) => TValue | undefined;
type Refusal = { readonly ok: false; readonly message: string };

const VALUELESS = ["isEmpty", "isNotEmpty"] as const;
const EQUALITY = ["eq", "ne"] as const;
const TEXTUAL = ["iLike", "notILike", ...EQUALITY] as const;
const MEMBERSHIP = ["inArray", "notInArray"] as const;
const COMPARISON = [...EQUALITY, "lt", "lte", "gt", "gte"] as const;

export function parseTextOperand(field: string, raw: RawWireFilter, parse: ParseOne<string>): Parsed<TextOperand> {
  const operator = raw.operator ?? "iLike";
  if (isOneOf(VALUELESS, operator)) return { ok: true, value: { operator } };
  if (isOneOf(TEXTUAL, operator)) {
    return withOperator(operator, parseSingleValue(field, operator, raw.value, parse));
  }
  return refuseOperator(field, operator);
}

export function parseChoiceOperand<TValue extends string>(
  field: string,
  raw: RawWireFilter,
  parse: ParseOne<TValue>,
): Parsed<ChoiceOperand<TValue>> {
  const operator = raw.operator ?? (typeof raw.value === "string" ? "eq" : "inArray");
  if (isOneOf(VALUELESS, operator)) return { ok: true, value: { operator } };
  if (isOneOf(EQUALITY, operator)) {
    return withOperator(operator, parseSingleValue(field, operator, raw.value, parse));
  }
  if (isOneOf(MEMBERSHIP, operator)) return withOperator(operator, parseValueList(field, raw.value, parse));
  return refuseOperator(field, operator);
}

export function parseOrderedOperand<TValue>(
  field: string,
  raw: RawWireFilter,
  parse: ParseOne<TValue>,
): Parsed<OrderedOperand<TValue>> {
  const operator = raw.operator ?? (typeof raw.value === "string" ? "eq" : "isBetween");
  if (isOneOf(VALUELESS, operator)) return { ok: true, value: { operator } };
  if (operator === "isBetween") return withOperator(operator, parseRange(field, raw.value, parse));
  if (isOneOf(COMPARISON, operator)) {
    return withOperator(operator, parseSingleValue(field, operator, raw.value, parse));
  }
  return refuseOperator(field, operator);
}

export function parseBooleanOperand(
  field: string,
  raw: RawWireFilter,
  parse: ParseOne<boolean>,
): Parsed<BooleanOperand> {
  const operator = raw.operator ?? "eq";
  if (!isOneOf(EQUALITY, operator)) return refuseOperator(field, operator);
  return withOperator(operator, parseSingleValue(field, operator, raw.value, parse));
}

function isOneOf<TOperator extends FilterOperator>(
  operators: readonly TOperator[],
  operator: FilterOperator,
): operator is TOperator {
  return operators.some((candidate) => candidate === operator);
}

function withOperator<TOperator extends FilterOperator, TValue>(
  operator: TOperator,
  parsed: Parsed<TValue>,
): Parsed<{ readonly operator: TOperator; readonly value: TValue }> {
  return parsed.ok ? { ok: true, value: { operator, value: parsed.value } } : parsed;
}

function refuseOperator(field: string, operator: FilterOperator): Refusal {
  return { ok: false, message: `Operator "${operator}" is not allowed for field "${field}"` };
}
