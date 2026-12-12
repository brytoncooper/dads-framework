import type { PostgresQuery } from "../postgres-types.js";
import type { PostgresAccessFilter } from "./compile-filter.js";
import type { QueryTemplateAdapter } from "./query-template.js";
import type { ResolvedFilterPlan } from "./resolve-filter.js";

type ShapedQuery = PostgresQuery & { readonly kind: string; readonly canPrepare?: boolean };

/** Compiled authorization queries: text, kind, and prepare decision are the shape. */
export function compiledQueryAdapter<Query extends ShapedQuery>(): QueryTemplateAdapter<Query> {
  return {
    text: (query) => query.text,
    values: (query) => query.values ?? [],
    withValues: (query, values) => Object.freeze({ ...query, values }),
    sameShape: (left, right) =>
      left.text === right.text &&
      left.kind === right.kind &&
      left.canPrepare === right.canPrepare &&
      left.query_timeout === right.query_timeout &&
      (left.values === undefined) === (right.values === undefined),
  };
}

/** Embeddable filter predicates: SQL text is the shape. */
export const filterAdapter: QueryTemplateAdapter<PostgresAccessFilter> = {
  text: (filter) => filter.sql,
  values: (filter) => filter.values,
  withValues: (filter, values) => Object.freeze({ ...filter, values }),
  sameShape: (left, right) => left.sql === right.sql,
};

/** Resolve-filter plans: tagged query text and branch columns are the shape. */
export const resolvedFilterPlanAdapter: QueryTemplateAdapter<ResolvedFilterPlan> = {
  text: (plan) => plan.query.text,
  values: (plan) => plan.query.values ?? [],
  withValues: (plan, values) => ({ ...plan, query: { ...plan.query, values } }),
  sameShape: (left, right) =>
    left.query.text === right.query.text &&
    left.query.query_timeout === right.query.query_timeout &&
    (left.query.values === undefined) === (right.query.values === undefined) &&
    JSON.stringify(left.branches) === JSON.stringify(right.branches),
};
