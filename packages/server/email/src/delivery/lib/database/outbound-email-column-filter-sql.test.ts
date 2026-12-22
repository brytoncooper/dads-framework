/** The SQL each parsed header filter becomes, read back from Postgres's dialect. */
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { outboundEmailColumnFilterSql } from "./outbound-email-column-filter-sql.js";
import { outboundEmailColumnFilters } from "./outbound-email-column-filters.js";

const dialect = new PgDialect();

function compiled(condition: SQL | undefined) {
  if (condition === undefined) throw new Error("expected a condition");
  return dialect.sqlToQuery(condition);
}

function filtered(filters: string, joinOperator?: "and" | "or") {
  const clauses = outboundEmailColumnFilters.parse(filters);
  return compiled(outboundEmailColumnFilterSql({ clauses, joinOperator }));
}

const TEMPLATE = '"outbound_emails"."template_name"';
const STATUS = '"outbound_emails"."status"';
const CREATED = '"outbound_emails"."created_at"';
const SENT = '"outbound_emails"."sent_at"';
const DAY = "2026-11-04T00:00:00.000Z";
const NEXT_DAY = "2026-11-05T00:00:00.000Z";

describe("outboundEmailColumnFilterSql", () => {
  it("filters nothing without a filter or a clause", () => {
    expect(outboundEmailColumnFilterSql(undefined)).toBeUndefined();
    expect(outboundEmailColumnFilterSql({ clauses: [] })).toBeUndefined();
    expect(outboundEmailColumnFilterSql({ clauses: [], joinOperator: "or" })).toBeUndefined();
  });

  it.each([
    ["templateName.eq.orders.ready", `${TEMPLATE} = $1`, ["orders.ready"]],
    ["templateName.ne.orders.ready", `${TEMPLATE} <> $1`, ["orders.ready"]],
    ["templateName.iLike.ready", `${TEMPLATE} ilike $1`, ["%ready%"]],
    ["templateName.notILike.ready", `${TEMPLATE} not ilike $1`, ["%ready%"]],
    ["templateName.isEmpty", `(${TEMPLATE} is null or ${TEMPLATE} = $1)`, [""]],
    ["templateName.isNotEmpty", `(${TEMPLATE} is not null and ${TEMPLATE} <> $1)`, [""]],
    ["status.eq.sent", `${STATUS} = $1`, ["sent"]],
    ["status.ne.sent", `${STATUS} <> $1`, ["sent"]],
    ["status.inArray.sent,failed", `${STATUS} in ($1, $2)`, ["sent", "failed"]],
    ["status.notInArray.sent,failed", `${STATUS} not in ($1, $2)`, ["sent", "failed"]],
    ["status.isEmpty", `${STATUS} is null`, []],
    ["status.isNotEmpty", `${STATUS} is not null`, []],
    ["createdAt.eq.2026-11-04", `${CREATED} = $1`, [DAY]],
    ["createdAt.ne.2026-11-04", `${CREATED} <> $1`, [DAY]],
    ["createdAt.lt.2026-11-04", `${CREATED} < $1`, [DAY]],
    ["createdAt.lte.2026-11-04", `${CREATED} <= $1`, [DAY]],
    ["createdAt.gt.2026-11-04", `${CREATED} > $1`, [DAY]],
    ["createdAt.gte.2026-11-04", `${CREATED} >= $1`, [DAY]],
    ["createdAt.isBetween.2026-11-04,2026-11-05", `(${CREATED} >= $1 and ${CREATED} <= $2)`, [DAY, NEXT_DAY]],
    ["sendAt.isBetween.2026-11-04,", `"outbound_emails"."send_at" >= $1`, [DAY]],
    ["sentAt.isBetween.,2026-11-05", `${SENT} <= $1`, [NEXT_DAY]],
    ["sentAt.isEmpty", `${SENT} is null`, []],
    ["sentAt.isNotEmpty", `${SENT} is not null`, []],
  ])("compiles %s", (filters, text, params) => {
    expect(filtered(filters)).toMatchObject({ sql: text, params });
  });

  it("takes LIKE wildcards and the escape character literally", () => {
    const query = compiled(
      outboundEmailColumnFilterSql({
        clauses: [{ field: "templateName", kind: "text", operator: "iLike", value: "50%_off\\" }],
      }),
    );

    expect(query.params).toEqual(["%50\\%\\_off\\\\%"]);
  });

  it.each(["and", "or"] as const)("joins clauses with %s", (joinOperator) => {
    const query = filtered("status.eq.sent*templateName.iLike.ready", joinOperator);

    expect(query.sql).toBe(`(${STATUS} = $1 ${joinOperator} ${TEMPLATE} ilike $2)`);
  });

  it("joins with and when no operator is named", () => {
    expect(filtered("status.eq.sent*sentAt.isEmpty").sql).toBe(`(${STATUS} = $1 and ${SENT} is null)`);
  });

  it("parenthesizes a condition the caller compiled", () => {
    const query = compiled(outboundEmailColumnFilterSql(sql`first OR second`));

    expect(query.sql).toBe("(first OR second)");
  });

  it("refuses a column or a status the log does not have", () => {
    expect(() => outboundEmailColumnFilters.parse("envelope.eq.x")).toThrow(/Unknown filter field/);
    expect(() => outboundEmailColumnFilters.parse("status.eq.SENT")).toThrow(/Invalid value/);
  });

  it.each([
    ["unknown field", { clauses: [{ field: "envelope", kind: "text", operator: "eq", value: "x" }] }],
    ["unknown text operator", { clauses: [{ field: "templateName", kind: "text", operator: "regex", value: "x" }] }],
    ["unknown status operator", { clauses: [{ field: "status", kind: "enum", operator: "iLike", value: "sent" }] }],
    [
      "unknown date operator with value",
      { clauses: [{ field: "sentAt", kind: "date", operator: "approx", value: new Date() }] },
    ],
    ["unknown date operator without value", { clauses: [{ field: "sentAt", kind: "date", operator: "bogus" }] }],
    ["empty isBetween bounds", { clauses: [{ field: "sentAt", kind: "date", operator: "isBetween", value: {} }] }],
  ] as const)("fails closed at runtime on %s", (_label, malformed) => {
    expect(() => {
      Reflect.apply(outboundEmailColumnFilterSql, undefined, [malformed]);
    }).toThrow(/Unsupported outbound email filter|Invalid outbound email filter/);
  });
});
