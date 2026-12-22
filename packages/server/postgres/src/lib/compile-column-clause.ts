import type { AnyFilterClause } from "@dads-framework/core/contract";
import {
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";

type Valued = Extract<AnyFilterClause, { readonly value: unknown }>;
type ValuedClause<TKind extends AnyFilterClause["kind"]> = Extract<Valued, { readonly kind: TKind }>;

/** Escapes `%`, `_` and `\`, so text a user typed matches literally in a `LIKE` pattern. */
export function escapeLikePattern(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Compiles one clause against a column, or against an expression standing in
 * for one, such as the `coalesce(...)` a table cell shows.
 *
 * A `NULL` matches no comparison except `notILike`: a row with no name does
 * not contain the text. Empty text counts as empty.
 */
export function compileColumnClause(column: SQLWrapper, clause: AnyFilterClause): SQL {
  return "value" in clause ? compileComparison(column, clause) : compileEmptiness(column, clause);
}

function compileEmptiness(column: SQLWrapper, { kind, operator }: Exclude<AnyFilterClause, Valued>): SQL {
  if (operator === "isEmpty") {
    return kind === "text" ? sql`(${isNull(column)} or ${eq(column, "")})` : isNull(column);
  }
  return kind === "text" ? sql`(${isNotNull(column)} and ${ne(column, "")})` : isNotNull(column);
}

function compileComparison(column: SQLWrapper, clause: Valued): SQL {
  switch (clause.kind) {
    case "text":
      return compileText(column, clause);
    case "enum":
    case "id":
      return compileChoice(column, clause);
    case "boolean":
      return clause.operator === "eq" ? eq(column, clause.value) : ne(column, clause.value);
    case "number":
    case "date":
      return compileOrdered(column, clause);
  }
}

function compileText(column: SQLWrapper, clause: ValuedClause<"text">): SQL {
  const pattern = `%${escapeLikePattern(clause.value)}%`;
  switch (clause.operator) {
    case "iLike":
      return sql`${column} ilike ${pattern} escape '\\'`;
    case "notILike":
      return sql`(${isNull(column)} or ${column} not ilike ${pattern} escape '\\')`;
    case "eq":
      return eq(column, clause.value);
    case "ne":
      return ne(column, clause.value);
  }
}

function compileChoice(column: SQLWrapper, clause: ValuedClause<"enum" | "id">): SQL {
  switch (clause.operator) {
    case "eq":
      return eq(column, clause.value);
    case "ne":
      return ne(column, clause.value);
    case "inArray":
      return inArray(column, [...clause.value]);
    case "notInArray":
      return notInArray(column, [...clause.value]);
  }
}

function compileOrdered(column: SQLWrapper, clause: ValuedClause<"number" | "date">): SQL {
  switch (clause.operator) {
    case "eq":
      return eq(column, clause.value);
    case "ne":
      return ne(column, clause.value);
    case "lt":
      return lt(column, clause.value);
    case "lte":
      return lte(column, clause.value);
    case "gt":
      return gt(column, clause.value);
    case "gte":
      return gte(column, clause.value);
    case "isBetween":
      return compileRange(column, clause.value);
  }
}

/** A range open at both ends still asks for a value, so it is never dropped. */
function compileRange(column: SQLWrapper, { from, to }: ValuedRange): SQL {
  if (from !== undefined && to !== undefined) return sql`(${gte(column, from)} and ${lte(column, to)})`;
  if (from !== undefined) return gte(column, from);
  return to === undefined ? isNotNull(column) : lte(column, to);
}

type ValuedRange = Extract<ValuedClause<"number" | "date">, { readonly operator: "isBetween" }>["value"];
