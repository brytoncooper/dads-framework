import { describe, expect, it } from "vitest";
import { z } from "zod";

import { filterField, filterSpec, headerFilterOperators } from "./index.js";

const statusSchema = z.enum(["OPEN", "CLOSED", "CANCELLED"]);
const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_OWNER_ID = "00000000-0000-4000-8000-000000000002";

const everyOperator = filterSpec({
  name: filterField.text(),
  status: filterField.enum(statusSchema),
  ownerId: filterField.id(z.uuid()),
  quantity: filterField.number(),
  dueDate: filterField.date(),
  active: filterField.boolean(),
});

const restricted = filterSpec({
  name: filterField.text({ operators: ["iLike", "eq"] }),
  status: filterField.enum(statusSchema, { operators: ["eq", "inArray"] }),
  ownerId: filterField.id(z.uuid(), { operators: ["eq"] }),
  quantity: filterField.number({ operators: ["gte", "lte"] }),
  dueDate: filterField.date({ operators: ["isBetween"] }),
  active: filterField.boolean({ operators: ["eq"] }),
});

describe("filterField without an allowlist", () => {
  it.each([
    ["name", everyOperator.fields.name.operators, "a"],
    ["status", everyOperator.fields.status.operators, "OPEN"],
    ["ownerId", everyOperator.fields.ownerId.operators, OWNER_ID],
    ["quantity", everyOperator.fields.quantity.operators, "1"],
    ["dueDate", everyOperator.fields.dueDate.operators, "2026-11-05"],
    ["active", everyOperator.fields.active.operators, "true"],
  ])("accepts every operator of %s's kind", (field, operators, value) => {
    const parsed = everyOperator.parse(operators.map((operator) => `${field}.${operator}.${value}`).join("*"));

    expect(parsed.map((clause) => clause.operator)).toEqual(operators);
  });

  it("gives a bare value the kind's default operator", () => {
    expect(everyOperator.fields.name.defaultOperator).toBe("iLike");
    expect(everyOperator.fields.status.defaultOperator).toBe("eq");
    expect(everyOperator.fields.ownerId.defaultOperator).toBe("eq");
    expect(everyOperator.fields.quantity.defaultOperator).toBe("eq");
    expect(everyOperator.fields.dueDate.defaultOperator).toBe("eq");
    expect(everyOperator.fields.active.defaultOperator).toBe("eq");
  });
});

describe("filterField operators allowlist", () => {
  it("accepts listed operators, written or defaulted, and exposes the list on the field", () => {
    expect(
      restricted.parse(
        `name.1042*status.OPEN,CLOSED*quantity.gte.5*dueDate.2026-11-05,2026-11-10*active.true*ownerId.eq.${OWNER_ID}`,
      ),
    ).toEqual([
      { field: "name", kind: "text", operator: "iLike", value: "1042" },
      { field: "status", kind: "enum", operator: "inArray", value: ["OPEN", "CLOSED"] },
      { field: "quantity", kind: "number", operator: "gte", value: 5 },
      {
        field: "dueDate",
        kind: "date",
        operator: "isBetween",
        value: { from: new Date("2026-11-05T00:00:00.000Z"), to: new Date("2026-11-10T00:00:00.000Z") },
      },
      { field: "active", kind: "boolean", operator: "eq", value: true },
      { field: "ownerId", kind: "id", operator: "eq", value: OWNER_ID },
    ]);
    expect(restricted.fields.quantity.operators).toEqual(["gte", "lte"]);
  });

  it.each([
    ["name.notILike.a", 'Operator "notILike" is not allowed for field "name". Allowed operators: iLike, eq'],
    ["quantity.lt.5", 'Operator "lt" is not allowed for field "quantity". Allowed operators: gte, lte'],
    ["quantity.lt.abc", 'Operator "lt" is not allowed for field "quantity". Allowed operators: gte, lte'],
    ["active.ne.true", 'Operator "ne" is not allowed for field "active". Allowed operators: eq'],
    ["status.isEmpty", 'Operator "isEmpty" is not allowed for field "status". Allowed operators: eq, inArray'],
    [
      `ownerId.${OWNER_ID},${OTHER_OWNER_ID}`,
      'Operator "inArray" is not allowed for field "ownerId". Allowed operators: eq',
    ],
  ])("refuses %s and says what is allowed", (filters, message) => {
    expect(restricted.filtersSchema.safeParse(filters).error?.issues[0]?.message).toBe(message);
  });

  it("gives a bare value the first listed operator when the kind's default is not listed", () => {
    expect(restricted.fields.dueDate.defaultOperator).toBe("isBetween");
    expect(restricted.parse("dueDate.2026-11-05*quantity.5")).toEqual([
      {
        field: "dueDate",
        kind: "date",
        operator: "isBetween",
        value: { from: new Date("2026-11-05T00:00:00.000Z") },
      },
      { field: "quantity", kind: "number", operator: "gte", value: 5 },
    ]);
  });

  it("gives a bare list a listed list operator, not the first listed operator", () => {
    const spec = filterSpec({
      status: filterField.enum(statusSchema, { operators: ["ne", "inArray"] }),
      negated: filterField.enum(statusSchema, { operators: ["ne", "notInArray"] }),
    });

    expect(spec.parse("status.OPEN,CLOSED*negated.OPEN,CLOSED*status.OPEN")).toEqual([
      { field: "status", kind: "enum", operator: "inArray", value: ["OPEN", "CLOSED"] },
      { field: "negated", kind: "enum", operator: "notInArray", value: ["OPEN", "CLOSED"] },
      { field: "status", kind: "enum", operator: "ne", value: "OPEN" },
    ]);
  });

  describe("listing valueless operators", () => {
    const spec = filterSpec({
      status: filterField.enum(statusSchema, { operators: ["isEmpty", "inArray"] }),
      onlyEmpty: filterField.enum(statusSchema, { operators: ["isEmpty", "isNotEmpty"] }),
    });

    it("never gives a bare value a valueless operator", () => {
      expect(spec.fields.status.defaultOperator).toBe("inArray");
      expect(spec.parse("status.OPEN*status.isEmpty")).toEqual([
        { field: "status", kind: "enum", operator: "inArray", value: ["OPEN"] },
        { field: "status", kind: "enum", operator: "isEmpty" },
      ]);
    });

    it.each(["onlyEmpty.OPEN", "onlyEmpty.OPEN,CLOSED"])("refuses %s when no listed operator takes a value", (raw) => {
      expect(() => spec.parse(raw)).toThrow(
        'Field "onlyEmpty" allows only operators that take no value (isEmpty, isNotEmpty), so a value cannot be given for it. Write the operator without a value, for example "onlyEmpty.isEmpty"',
      );
      expect(spec.parse("onlyEmpty.isNotEmpty")).toEqual([
        { field: "onlyEmpty", kind: "enum", operator: "isNotEmpty" },
      ]);
    });
  });
});

describe("headerFilterOperators", () => {
  it("accepts and defaults exactly as a field with no allowlist does", () => {
    const header = {
      name: filterField.text({ operators: headerFilterOperators.text }),
      status: filterField.enum(statusSchema, { operators: headerFilterOperators.choice }),
      ownerId: filterField.id(z.uuid(), { operators: headerFilterOperators.choice }),
      dueDate: filterField.date({ operators: headerFilterOperators.date }),
    };

    for (const field of ["name", "status", "ownerId", "dueDate"] as const) {
      expect(header[field].operators).toEqual(everyOperator.fields[field].operators);
      expect(header[field].defaultOperator).toBe(everyOperator.fields[field].defaultOperator);
    }
  });
});
