import type { AnyFilterClause, FilterJoinOperator } from "@dads-framework/core/contract";
import { and, or, type Column, type SQL } from "drizzle-orm";

import { compileColumnClause } from "./compile-column-clause.js";

/**
 * Compiles a field that is not one plain column. `undefined` adds no
 * predicate. Declared as a method so a resolver for one field's clause fits a
 * map over every field's.
 */
export type FilterColumnResolver<TClause extends AnyFilterClause> = {
  resolve(clause: TClause): SQL | undefined;
}["resolve"];

export type FilterColumnTarget<TClause extends AnyFilterClause> = Column | FilterColumnResolver<TClause>;

/** One column or resolver for every field the clauses can name. */
export type FilterColumnMap<TClause extends AnyFilterClause> = {
  readonly [K in TClause["field"]]: FilterColumnTarget<Extract<TClause, { readonly field: K }>>;
};

/**
 * Compiles the clauses `filterSpec(...).parse()` returns into one predicate,
 * or `undefined` when there are none. Throws on a field `columnMap` does not
 * own, so a filter is never silently ignored.
 *
 * Filters only narrow what the caller may already see: combine the result as
 * `and(authorizedPredicate, filters)`. An `or` join is parenthesized, so it
 * cannot reach past that `and`.
 */
export function compileFilters<TClause extends AnyFilterClause>(
  clauses: readonly TClause[] | undefined,
  joinOperator: FilterJoinOperator = "and",
  columnMap: FilterColumnMap<TClause>,
): SQL | undefined {
  const predicates = (clauses ?? []).map((clause) => compileClause(clause, columnMap));
  return joinOperator === "or" ? or(...predicates) : and(...predicates);
}

function compileClause<TClause extends AnyFilterClause>(
  clause: TClause,
  columnMap: FilterColumnMap<TClause>,
): SQL | undefined {
  const field: TClause["field"] = clause.field;
  // Own keys only: `constructor` is a name a caller can send, not a column.
  if (!Object.hasOwn(columnMap, field)) {
    throw new Error(`No column is mapped for filter field ${JSON.stringify(field)}.`);
  }
  const target: FilterColumnTarget<TClause> = columnMap[field];
  return typeof target === "function" ? target(clause) : compileColumnClause(target, clause);
}
