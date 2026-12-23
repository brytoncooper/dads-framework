/**
 * Filter clauses evaluated in memory, for the fakes that stand in for a
 * domain's store in unit tests. A null or missing value matches no comparison
 * except `notILike`, as `compileFilters` in `@dads-framework/postgres` answers:
 * a row with no name does not contain the text.
 */
import type { AnyFilterClause, FilterRangeValue } from "./filter-clauses.js";
import type { FilterJoinOperator } from "./filter-operators.js";

export type FilterableRowValue = string | number | boolean | Date | null | undefined;

type PresentRowValue = NonNullable<FilterableRowValue>;
type Valued<TClause> = Extract<TClause, { readonly value: unknown }>;
type ValuedClause<TKind extends AnyFilterClause["kind"]> = Valued<Extract<AnyFilterClause, { readonly kind: TKind }>>;
type Comparison = "eq" | "ne" | "lt" | "lte" | "gt" | "gte";

/**
 * Whether `row` satisfies `clauses`. A getter that returns an array matches
 * when any one of its values does. No clauses match every row.
 */
export function matchesFilters<TRow, TField extends string>(
  row: TRow,
  clauses: readonly AnyFilterClause<TField>[] | undefined,
  joinOperator: FilterJoinOperator = "and",
  getters: Readonly<Record<TField, (row: TRow) => FilterableRowValue | readonly FilterableRowValue[]>>,
): boolean {
  if (clauses === undefined || clauses.length === 0) return true;
  const check = (clause: AnyFilterClause<TField>) => {
    const value = getters[clause.field](row);
    return isValueList(value) ? value.some((entry) => matchesValue(entry, clause)) : matchesValue(value, clause);
  };
  return joinOperator === "or" ? clauses.some(check) : clauses.every(check);
}

function isValueList(
  value: FilterableRowValue | readonly FilterableRowValue[],
): value is readonly FilterableRowValue[] {
  return Array.isArray(value);
}

function matchesValue(candidate: FilterableRowValue, clause: AnyFilterClause): boolean {
  const isEmpty = candidate === null || candidate === undefined || candidate === "";
  if (clause.operator === "isEmpty") return isEmpty;
  if (clause.operator === "isNotEmpty") return !isEmpty;
  if (candidate === null || candidate === undefined) return clause.operator === "notILike";
  return "value" in clause && comparesTo(candidate, clause);
}

function comparesTo(candidate: PresentRowValue, clause: Valued<AnyFilterClause>): boolean {
  switch (clause.kind) {
    case "text":
      return matchesText(textOf(candidate), clause);
    case "enum":
    case "id":
      return matchesChoice(textOf(candidate), clause);
    case "boolean":
      return (Boolean(candidate) === clause.value) === (clause.operator === "eq");
    case "number":
      return clause.operator === "isBetween"
        ? isWithin(Number(candidate), clause.value)
        : compares(Number(candidate), clause.operator, clause.value);
    case "date":
      return clause.operator === "isBetween"
        ? isWithin(timeOf(candidate), timeRangeOf(clause.value))
        : compares(timeOf(candidate), clause.operator, clause.value.getTime());
  }
}

function matchesText(text: string, clause: ValuedClause<"text">): boolean {
  switch (clause.operator) {
    case "iLike":
      return text.toLowerCase().includes(clause.value.toLowerCase());
    case "notILike":
      return !text.toLowerCase().includes(clause.value.toLowerCase());
    case "eq":
      return text === clause.value;
    case "ne":
      return text !== clause.value;
  }
}

function matchesChoice(text: string, clause: ValuedClause<"enum" | "id">): boolean {
  switch (clause.operator) {
    case "eq":
      return text === clause.value;
    case "ne":
      return text !== clause.value;
    case "inArray":
      return clause.value.includes(text);
    case "notInArray":
      return !clause.value.includes(text);
  }
}

/** A candidate that is no number at all (`NaN`) matches nothing, `ne` included. */
function compares(candidate: number, operator: Comparison, target: number): boolean {
  if (!Number.isFinite(candidate)) return false;
  switch (operator) {
    case "eq":
      return candidate === target;
    case "ne":
      return candidate !== target;
    case "lt":
      return candidate < target;
    case "lte":
      return candidate <= target;
    case "gt":
      return candidate > target;
    case "gte":
      return candidate >= target;
  }
}

function isWithin(candidate: number, { from, to }: FilterRangeValue<number>): boolean {
  if (!Number.isFinite(candidate)) return false;
  return (from === undefined || candidate >= from) && (to === undefined || candidate <= to);
}

function timeRangeOf({ from, to }: FilterRangeValue<Date>): FilterRangeValue<number> {
  return {
    ...(from === undefined ? {} : { from: from.getTime() }),
    ...(to === undefined ? {} : { to: to.getTime() }),
  };
}

function timeOf(candidate: PresentRowValue): number {
  if (candidate instanceof Date) return candidate.getTime();
  return typeof candidate === "string" ? Date.parse(candidate) : Number.NaN;
}

function textOf(candidate: PresentRowValue): string {
  return String(candidate);
}
