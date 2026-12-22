/**
 * What: every operator of `filterSpec` compiles to the SQL and the parameters
 * written out here.
 * Why: the text is compared whole. A dropped clause widens a list and a wrong
 * escape matches the wrong rows, and neither raises an error.
 */
import { filterField, filterSpec, type AnyFilterClause } from "@dads-framework/core/contract";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { boolean, integer, PgDialect, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import { compileColumnClause, escapeLikePattern } from "./compile-column-clause.js";
import { compileFilters, type FilterColumnMap } from "./compile-filters.js";

const orders = pgTable("orders", {
  tenantId: text("tenant_id").notNull(),
  name: text("name"),
  status: text("status").notNull(),
  ownerId: text("owner_id"),
  loads: integer("loads"),
  active: boolean("active").notNull(),
  dueAt: timestamp("due_at", { withTimezone: true }),
});

const spec = filterSpec({
  name: filterField.text(),
  status: filterField.enum(z.enum(["OPEN", "CLOSED"])),
  owner: filterField.id(z.string()),
  loads: filterField.number(),
  active: filterField.boolean(),
  dueAt: filterField.date(),
});

type OrderClause = ReturnType<typeof spec.parse>[number];

const columns: FilterColumnMap<OrderClause> = {
  name: orders.name,
  status: orders.status,
  owner: orders.ownerId,
  loads: orders.loads,
  active: orders.active,
  dueAt: orders.dueAt,
};

const dialect = new PgDialect();

function rendered(compiled: SQL | undefined): readonly [string, readonly unknown[]] {
  if (compiled === undefined) throw new Error("Expected a predicate");
  const query = dialect.sqlToQuery(compiled);
  return [query.sql.replaceAll('"orders".', ""), query.params];
}

function compile(filters: string, joinOperator?: "and" | "or") {
  return rendered(compileFilters(spec.parse(filters), joinOperator, columns));
}

const NOV_5 = "2026-11-05T00:00:00.000Z";
const NOV_10 = "2026-11-10T00:00:00.000Z";

describe("compileFilters", () => {
  it.each<[string, string, readonly unknown[]]>([
    ["name.iLike.acme", `"name" ilike $1 escape '\\'`, ["%acme%"]],
    ["name.notILike.acme", `("name" is null or "name" not ilike $1 escape '\\')`, ["%acme%"]],
    ["name.eq.Acme", `"name" = $1`, ["Acme"]],
    ["name.ne.Acme", `"name" <> $1`, ["Acme"]],
    ["name.isEmpty", `("name" is null or "name" = $1)`, [""]],
    ["name.isNotEmpty", `("name" is not null and "name" <> $1)`, [""]],
    ["status.eq.OPEN", `"status" = $1`, ["OPEN"]],
    ["status.ne.OPEN", `"status" <> $1`, ["OPEN"]],
    ["status.inArray.OPEN,CLOSED", `"status" in ($1, $2)`, ["OPEN", "CLOSED"]],
    ["status.notInArray.OPEN,CLOSED", `"status" not in ($1, $2)`, ["OPEN", "CLOSED"]],
    ["status.isEmpty", `"status" is null`, []],
    ["status.isNotEmpty", `"status" is not null`, []],
    ["owner.eq.u1", `"owner_id" = $1`, ["u1"]],
    ["owner.ne.u1", `"owner_id" <> $1`, ["u1"]],
    ["owner.inArray.u1,u2", `"owner_id" in ($1, $2)`, ["u1", "u2"]],
    ["owner.notInArray.u1,u2", `"owner_id" not in ($1, $2)`, ["u1", "u2"]],
    ["owner.isEmpty", `"owner_id" is null`, []],
    ["owner.isNotEmpty", `"owner_id" is not null`, []],
    ["loads.eq.4", `"loads" = $1`, [4]],
    ["loads.ne.4", `"loads" <> $1`, [4]],
    ["loads.lt.4", `"loads" < $1`, [4]],
    ["loads.lte.4", `"loads" <= $1`, [4]],
    ["loads.gt.4", `"loads" > $1`, [4]],
    ["loads.gte.4", `"loads" >= $1`, [4]],
    ["loads.isBetween.4,8", `("loads" >= $1 and "loads" <= $2)`, [4, 8]],
    ["loads.isBetween.4,", `"loads" >= $1`, [4]],
    ["loads.isBetween.,8", `"loads" <= $1`, [8]],
    ["loads.isEmpty", `"loads" is null`, []],
    ["loads.isNotEmpty", `"loads" is not null`, []],
    ["active.eq.true", `"active" = $1`, [true]],
    ["active.ne.true", `"active" <> $1`, [true]],
    ["dueAt.eq.2026-11-05", `"due_at" = $1`, [NOV_5]],
    ["dueAt.ne.2026-11-05", `"due_at" <> $1`, [NOV_5]],
    ["dueAt.lt.2026-11-05", `"due_at" < $1`, [NOV_5]],
    ["dueAt.lte.2026-11-05", `"due_at" <= $1`, [NOV_5]],
    ["dueAt.gt.2026-11-05", `"due_at" > $1`, [NOV_5]],
    ["dueAt.gte.2026-11-05", `"due_at" >= $1`, [NOV_5]],
    ["dueAt.isBetween.2026-11-05,2026-11-10", `("due_at" >= $1 and "due_at" <= $2)`, [NOV_5, NOV_10]],
    ["dueAt.isEmpty", `"due_at" is null`, []],
    ["dueAt.isNotEmpty", `"due_at" is not null`, []],
  ])("compiles %s", (filters, statement, params) => {
    expect(compile(filters)).toEqual([statement, params]);
  });

  it("matches LIKE wildcards a user typed literally", () => {
    expect(escapeLikePattern("50%_off\\now")).toBe("50\\%\\_off\\\\now");
    expect(compile("name.iLike.100%_feed")[1]).toEqual(["%100\\%\\_feed%"]);
    expect(compile("name.notILike.100%_feed")[1]).toEqual(["%100\\%\\_feed%"]);
    expect(compile("name.eq.100%_feed")[1]).toEqual(["100%_feed"]);
  });

  it("sends a value that reads as SQL as a parameter", () => {
    expect(compile("name.eq.' or 1=1 --")).toEqual([`"name" = $1`, ["' or 1=1 --"]]);
  });

  it("joins with and unless told or", () => {
    const params = ["%acme%", "OPEN"];
    const joined = (word: string) => `("name" ilike $1 escape '\\' ${word} "status" = $2)`;

    expect(compile("name.acme*status.OPEN")).toEqual([joined("and"), params]);
    expect(compile("name.acme*status.OPEN", "and")).toEqual([joined("and"), params]);
    expect(compile("name.acme*status.OPEN", "or")).toEqual([joined("or"), params]);
  });

  it("keeps an or join inside the authorization predicate it is combined with", () => {
    const filters = compileFilters(spec.parse("loads.4*status.OPEN"), "or", columns);

    expect(rendered(and(eq(orders.tenantId, "t1"), filters))).toEqual([
      `("tenant_id" = $1 and ("loads" = $2 or "status" = $3))`,
      ["t1", 4, "OPEN"],
    ]);
  });

  it("keeps each clause whole inside an or join", () => {
    expect(compile("loads.isBetween.4,8*name.isNotEmpty", "or")[0]).toBe(
      `(("loads" >= $1 and "loads" <= $2) or ("name" is not null and "name" <> $3))`,
    );
  });

  it.each(["and", "or"] as const)("compiles no clauses to no predicate under %s", (joinOperator) => {
    expect(compileFilters(undefined, joinOperator, columns)).toBeUndefined();
    expect(compileFilters([], joinOperator, columns)).toBeUndefined();
  });

  it("hands a mapped resolver its own field's clause and uses what it returns", () => {
    const label = sql`coalesce(${orders.name}, 'Untitled')`;
    const name = vi.fn((clause: Extract<OrderClause, { readonly field: "name" }>) =>
      compileColumnClause(label, clause),
    );
    const clauses = spec.parse("name.eq.Untitled*loads.4");

    const compiled = compileFilters(clauses, "and", { ...columns, name });

    expect(rendered(compiled)).toEqual([`(coalesce("name", 'Untitled') = $1 and "loads" = $2)`, ["Untitled", 4]]);
    expect(name).toHaveBeenCalledExactlyOnceWith(clauses[0]);
  });

  it("drops only the clause whose resolver has no predicate to add", () => {
    const compiled = compileFilters(spec.parse("name.acme*loads.4"), "or", { ...columns, name: () => undefined });

    expect(rendered(compiled)).toEqual([`"loads" = $1`, [4]]);
  });

  it.each(["secret", "constructor", "__proto__"])("throws on the unmapped field %s", (field) => {
    const clauses: readonly AnyFilterClause[] = [{ field, kind: "text", operator: "eq", value: "x" }];

    expect(() => compileFilters<AnyFilterClause>(clauses, "and", columnsByName())).toThrow(
      `No column is mapped for filter field "${field}".`,
    );
  });

  it("asks a range with no bounds for a value rather than dropping it", () => {
    expect(
      rendered(
        compileColumnClause(orders.loads, {
          field: "loads",
          kind: "number",
          operator: "isBetween",
          value: {},
        }),
      ),
    ).toEqual([`"loads" is not null`, []]);
  });

  it("requires every field of the spec to be mapped", () => {
    expectTypeOf<typeof columns>().toExtend<FilterColumnMap<OrderClause>>();
    expectTypeOf<Pick<typeof columns, "name">>().not.toExtend<FilterColumnMap<OrderClause>>();
  });
});

/** The same columns, typed as a map that cannot promise which fields it holds. */
function columnsByName(): Readonly<Record<string, FilterColumnMap<AnyFilterClause>[string]>> {
  return { name: orders.name };
}
