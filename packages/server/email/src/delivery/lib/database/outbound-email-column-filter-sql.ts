/**
 * The log's column filters as one condition on the outbox table. A date
 * compares as the instant it parsed to, so a bare day means its UTC midnight.
 */
import {
  and,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  is,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notIlike,
  notInArray,
  or,
  sql,
  SQL,
} from "drizzle-orm";

import type {
  DateFilterClause,
  EnumFilterClause,
  FilterRangeValue,
  TextFilterClause,
} from "@dads-framework/core/contract";

import { containsPattern } from "../logic/contains-pattern.js";
import type { OutboundEmailStatus } from "../outbound-email-status.js";
import { outboundEmail } from "./generated-tables/outbound-emails.tables.js";
import type { OutboundEmailColumnFilter, OutboundEmailFilterClause } from "./outbound-email-column-filters.js";

type TimestampColumn = typeof outboundEmail.createdAt | typeof outboundEmail.sendAt | typeof outboundEmail.sentAt;

/**
 * Undefined when nothing is filtered. The result is self-contained, so ANDing
 * it with another condition never lets an `or` join reach past that condition.
 */
export function outboundEmailColumnFilterSql(filter: OutboundEmailColumnFilter | undefined): SQL | undefined {
  if (filter === undefined) return undefined;
  if (is(filter, SQL)) return sql`(${filter})`;
  const conditions = filter.clauses.map(clauseSql);
  return filter.joinOperator === "or" ? or(...conditions) : and(...conditions);
}

function clauseSql(clause: OutboundEmailFilterClause): SQL {
  switch (clause.field) {
    case "templateName":
      return templateNameSql(clause);
    case "status":
      return statusSql(clause);
    case "createdAt":
      return timestampSql(outboundEmail.createdAt, clause);
    case "sendAt":
      return timestampSql(outboundEmail.sendAt, clause);
    case "sentAt":
      return timestampSql(outboundEmail.sentAt, clause);
    default:
      return unexpectedFilter("field", clause);
  }
}

function templateNameSql(clause: TextFilterClause): SQL {
  const column = outboundEmail.templateName;
  switch (clause.operator) {
    case "iLike":
      return ilike(column, containsPattern(clause.value));
    case "notILike":
      return notIlike(column, containsPattern(clause.value));
    case "eq":
      return eq(column, clause.value);
    case "ne":
      return ne(column, clause.value);
    case "isEmpty":
      return requireSql(or(isNull(column), eq(column, "")), "templateName.isEmpty");
    case "isNotEmpty":
      return requireSql(and(isNotNull(column), ne(column, "")), "templateName.isNotEmpty");
    default:
      return unexpectedFilter("text operator", clause);
  }
}

function statusSql(clause: EnumFilterClause<string, OutboundEmailStatus>): SQL {
  const column = outboundEmail.status;
  switch (clause.operator) {
    case "eq":
      return eq(column, clause.value);
    case "ne":
      return ne(column, clause.value);
    case "inArray":
      return inArray(column, [...clause.value]);
    case "notInArray":
      return notInArray(column, [...clause.value]);
    case "isEmpty":
      return isNull(column);
    case "isNotEmpty":
      return isNotNull(column);
    default:
      return unexpectedFilter("status operator", clause);
  }
}

function timestampSql(column: TimestampColumn, clause: DateFilterClause): SQL {
  switch (clause.operator) {
    case "isEmpty":
      return isNull(column);
    case "isNotEmpty":
      return isNotNull(column);
    case "isBetween":
      return rangeSql(column, clause.value);
    case "eq":
    case "ne":
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return comparedToInstantSql(column, clause.operator, clause.value);
    default:
      return unexpectedFilter("date operator", clause);
  }
}

/** Both bounds are inclusive, and an absent one leaves that side open. */
function rangeSql(column: TimestampColumn, { from, to }: FilterRangeValue<Date>): SQL {
  return requireSql(
    and(from === undefined ? undefined : gte(column, from), to === undefined ? undefined : lte(column, to)),
    "isBetween requires at least one bound",
  );
}

function comparedToInstantSql(
  column: TimestampColumn,
  operator: "eq" | "ne" | "lt" | "lte" | "gt" | "gte",
  instant: Date,
): SQL {
  switch (operator) {
    case "eq":
      return eq(column, instant);
    case "ne":
      return ne(column, instant);
    case "lt":
      return lt(column, instant);
    case "lte":
      return lte(column, instant);
    case "gt":
      return gt(column, instant);
    case "gte":
      return gte(column, instant);
    default:
      return unexpectedFilter("date comparison operator", operator);
  }
}

function requireSql(condition: SQL | undefined, description: string): SQL {
  if (condition === undefined) throw new Error(`Invalid outbound email filter: ${description}.`);
  return condition;
}

function unexpectedFilter(label: string, value: never): never {
  throw new Error(`Unsupported outbound email filter ${label}: ${JSON.stringify(value)}.`);
}
