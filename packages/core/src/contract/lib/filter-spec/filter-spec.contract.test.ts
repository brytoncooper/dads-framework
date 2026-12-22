import { describe, expect, it } from "vitest";
import { z } from "zod";

import { listQuery } from "../list-query.js";
import { decodeFilterParamString, filterField, filterSpec } from "./index.js";

const spec = filterSpec({
  name: filterField.text({ maxLength: 20 }),
  status: filterField.enum(z.enum(["OPEN", "CLOSED", "CANCELLED"])),
  dueDate: filterField.date(),
  quantity: filterField.number(),
  active: filterField.boolean(),
  ownerId: filterField.id(z.uuid()),
});
const query = listQuery({ ...spec.queryShape });
const OWNER_ID = "00000000-0000-4000-8000-000000000001";

function refusalOf(filters: string): string | undefined {
  return query.safeParse({ filters }).error?.issues[0]?.message;
}

describe("filterSpec", () => {
  it("parses one compact string into a typed clause per filter", () => {
    const parsed = query.parse({
      filters:
        "name.1042*status.OPEN,CLOSED*dueDate.isBetween.2026-11-05,2026-11-10*quantity.gte.5*active.true" +
        `*ownerId.${OWNER_ID}`,
      joinOperator: "or",
    });

    expect(parsed.joinOperator).toBe("or");
    expect(spec.parse(parsed.filters)).toEqual([
      { field: "name", kind: "text", operator: "iLike", value: "1042" },
      { field: "status", kind: "enum", operator: "inArray", value: ["OPEN", "CLOSED"] },
      {
        field: "dueDate",
        kind: "date",
        operator: "isBetween",
        value: { from: new Date("2026-11-05T00:00:00.000Z"), to: new Date("2026-11-10T00:00:00.000Z") },
      },
      { field: "quantity", kind: "number", operator: "gte", value: 5 },
      { field: "active", kind: "boolean", operator: "eq", value: true },
      { field: "ownerId", kind: "id", operator: "eq", value: OWNER_ID },
    ]);
  });

  it("holds no clauses when the parameter is absent or empty", () => {
    expect(spec.parse(undefined)).toEqual([]);
    expect(spec.parse("")).toEqual([]);
    expect(query.parse({}).filters).toBeUndefined();
  });

  it("reads a date as epoch milliseconds, an offset datetime, or a UTC day", () => {
    const start = Date.UTC(2026, 10, 5);
    const valueOf = (filters: string) => spec.parse(filters).map((clause) => ("value" in clause ? clause.value : null));

    expect(valueOf(`dueDate.${String(start)}`)).toEqual([new Date(start)]);
    expect(valueOf("dueDate.2026-11-05")).toEqual([new Date(start)]);
    expect(valueOf("dueDate.2026-11-05T02:00:00.000+02:00")).toEqual([new Date(start)]);
  });

  it("reads a half-open range on either side", () => {
    expect(spec.parse("quantity.isBetween.1,*quantity.isBetween.,5")).toEqual([
      { field: "quantity", kind: "number", operator: "isBetween", value: { from: 1 } },
      { field: "quantity", kind: "number", operator: "isBetween", value: { to: 5 } },
    ]);
  });

  it("handles escaped delimiters and a text value that looks like an operator", () => {
    expect(spec.parse("name.gte\\.foo\\*bar\\,baz*name.ne*name.eq.a\\\\b")).toEqual([
      { field: "name", kind: "text", operator: "iLike", value: "gte.foo*bar,baz" },
      { field: "name", kind: "text", operator: "iLike", value: "ne" },
      { field: "name", kind: "text", operator: "eq", value: "a\\b" },
    ]);
  });

  it("supports isEmpty and isNotEmpty with or without a trailing dot", () => {
    expect(spec.parse("name.isEmpty*dueDate.isNotEmpty.")).toEqual([
      { field: "name", kind: "text", operator: "isEmpty" },
      { field: "dueDate", kind: "date", operator: "isNotEmpty" },
    ]);
  });

  it.each([
    ["secret.abc", "Unknown filter field: secret"],
    ["constructor.abc", "Unknown filter field: constructor"],
    ["__proto__.abc", "Unknown filter field: __proto__"],
    ["name", "Malformed filters query parameter"],
    [".abc", "Malformed filters query parameter"],
    ["name.a*", "Malformed filters query parameter"],
    ["status.iLike.OPEN", 'Operator "iLike" is not allowed for field "status"'],
    ["name.lt.a", 'Operator "lt" is not allowed for field "name"'],
    ["active.isEmpty", 'Operator "isEmpty" is not allowed for field "active"'],
    ["dueDate.isRelativeToToday.7", 'Operator "isRelativeToToday" is not allowed for field "dueDate"'],
    ["status.BOGUS", 'Invalid value "BOGUS" for field "status"'],
    ["status.OPEN,BOGUS", 'Invalid value "BOGUS" for field "status"'],
    ["ownerId.not-a-uuid", 'Invalid value "not-a-uuid" for field "ownerId"'],
    ["dueDate.not-a-date", 'Invalid value "not-a-date" for field "dueDate"'],
    ["dueDate.99999999999999999", 'Invalid value "99999999999999999" for field "dueDate"'],
    ["quantity.NaN", 'Invalid value "NaN" for field "quantity"'],
    ["quantity. ", 'Invalid value " " for field "quantity"'],
    ["active.yes", 'Invalid value "yes" for field "active"'],
    ["name.a,b", 'Operator "iLike" for "name" expects a single value'],
    [`name.${"x".repeat(21)}`, `Invalid value "${"x".repeat(21)}" for field "name"`],
    ["quantity.1,2,3", 'Range filter for "quantity" accepts at most two bounds'],
    ["quantity.isBetween.,", 'Range filter for "quantity" requires at least one bound'],
    ["quantity.isBetween.a,2", 'Invalid range start "a" for field "quantity"'],
    ["quantity.isBetween.1,b", 'Invalid range end "b" for field "quantity"'],
  ])("refuses %s", (filters, message) => {
    expect(refusalOf(filters)).toBe(message);
    expect(() => spec.parse(filters)).toThrow(message);
  });

  it("accepts twenty clauses and refuses twenty-one", () => {
    const filters = (count: number) => Array.from({ length: count }, () => "name.a").join("*");

    expect(spec.parse(filters(20))).toHaveLength(20);
    expect(refusalOf(filters(21))).toBe("At most 20 filter clauses are allowed");
  });

  it("refuses a join operator it does not know", () => {
    expect(query.safeParse({ filters: "name.a", joinOperator: "xor" }).success).toBe(false);
  });

  it("names the filterable fields in the parameter's description", () => {
    expect(spec.filtersSchema.meta()?.description).toContain("name, status, dueDate, quantity, active, ownerId");
  });
});

describe("decodeFilterParamString", () => {
  it("splits what was written without judging it", () => {
    expect(decodeFilterParamString("")).toEqual([]);
    expect(decodeFilterParamString("anything.gte.1,2*other.x")).toEqual([
      { id: "anything", operator: "gte", value: ["1", "2"] },
      { id: "other", value: "x" },
    ]);
    expect(decodeFilterParamString("anything")).toBeNull();
  });
});
