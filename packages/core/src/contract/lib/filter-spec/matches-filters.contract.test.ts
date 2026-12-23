import { describe, expect, it } from "vitest";
import { z } from "zod";

import { filterField, filterSpec, matchesFilters } from "./index.js";

const spec = filterSpec({
  name: filterField.text(),
  status: filterField.enum(z.enum(["OPEN", "CLOSED"])),
  dueDate: filterField.date(),
  quantity: filterField.number(),
  active: filterField.boolean(),
  tag: filterField.text(),
});

const textSpec = filterSpec({ name: filterField.text() });
const choiceSpec = filterSpec({ status: filterField.enum(z.enum(["OPEN", "CLOSED"])) });

type Row = {
  readonly name: string | null;
  readonly status: "OPEN" | "CLOSED";
  readonly dueDate: Date | string | null;
  readonly quantity: number | string | null;
  readonly active: boolean;
  readonly tags: readonly string[];
};

const getters = {
  name: (row: Row) => row.name,
  status: (row: Row) => row.status,
  dueDate: (row: Row) => row.dueDate,
  quantity: (row: Row) => row.quantity,
  active: (row: Row) => row.active,
  tag: (row: Row) => row.tags,
};

const row: Row = {
  name: "Acme Feeds",
  status: "OPEN",
  dueDate: new Date("2026-11-06T00:00:00.000Z"),
  quantity: 10,
  active: true,
  tags: ["red", "blue"],
};
const blank: Row = { ...row, name: null, dueDate: null, quantity: null, tags: [] };

function matches(candidate: Row, filters: string, joinOperator?: "and" | "or"): boolean {
  return matchesFilters(candidate, spec.parse(filters), joinOperator, getters);
}

describe("matchesFilters", () => {
  it.each([
    ["name.acme", "name.other"],
    ["name.notILike.other", "name.notILike.ACME"],
    ["name.eq.Acme Feeds", "name.eq.acme feeds"],
    ["name.ne.acme feeds", "name.ne.Acme Feeds"],
    ["name.isNotEmpty", "name.isEmpty"],
    ["status.OPEN", "status.CLOSED"],
    ["status.ne.CLOSED", "status.ne.OPEN"],
    ["status.OPEN,CLOSED", "status.notInArray.OPEN,CLOSED"],
    ["quantity.10", "quantity.11"],
    ["quantity.ne.11", "quantity.ne.10"],
    ["quantity.lt.11", "quantity.lt.10"],
    ["quantity.lte.10", "quantity.lte.9"],
    ["quantity.gt.9", "quantity.gt.10"],
    ["quantity.gte.10", "quantity.gte.11"],
    ["quantity.isBetween.10,10", "quantity.isBetween.11,"],
    ["quantity.isBetween.,10", "quantity.isBetween.,9"],
    ["dueDate.2026-11-06", "dueDate.2026-11-07"],
    ["dueDate.ne.2026-11-07", "dueDate.ne.2026-11-06"],
    ["dueDate.lt.2026-11-07", "dueDate.gt.2026-11-07"],
    ["dueDate.isBetween.2026-11-05,2026-11-06", "dueDate.isBetween.2026-11-07,"],
    ["active.true", "active.false"],
    ["active.ne.false", "active.ne.true"],
    ["tag.blue", "tag.green"],
  ])("matches %s and not %s", (matching, failing) => {
    expect(matches(row, matching)).toBe(true);
    expect(matches(row, failing)).toBe(false);
  });

  it("matches a missing value only as empty and as not containing text", () => {
    expect(matches(blank, "name.isEmpty*dueDate.isEmpty*quantity.isEmpty*name.notILike.x")).toBe(true);
    for (const filters of ["name.ne.x", "dueDate.ne.2026-11-06", "quantity.ne.1", "tag.ne.x"]) {
      expect(matches(blank, filters), filters).toBe(false);
    }
  });

  // The Postgres side of the same table is `compileColumnClause`, where only
  // `notILike` compiles to `column is null or …`.
  it.each([
    { name: null, notILike: true, iLike: false, eq: false, ne: false },
    { name: undefined, notILike: true, iLike: false, eq: false, ne: false },
    { name: "", notILike: true, iLike: false, eq: false, ne: true },
    { name: "Big ACME Feeds", notILike: false, iLike: true, eq: false, ne: true },
    { name: "acme", notILike: false, iLike: true, eq: true, ne: false },
    { name: "Other Feeds", notILike: true, iLike: false, eq: false, ne: true },
  ])("answers text comparisons with acme for $name as Postgres does", ({ name, ...expected }) => {
    const answers = Object.fromEntries(
      Object.keys(expected).map((operator) => [
        operator,
        matchesFilters({ name }, textSpec.parse(`name.${operator}.acme`), "and", {
          name: (candidate) => candidate.name,
        }),
      ]),
    );
    expect(answers).toEqual(expected);
  });

  it("matches no choice comparison on a missing value, negated ones included", () => {
    for (const filters of ["status.OPEN", "status.ne.OPEN", "status.OPEN,CLOSED", "status.notInArray.OPEN,CLOSED"]) {
      expect(matchesFilters({}, choiceSpec.parse(filters), "and", { status: () => null }), filters).toBe(false);
    }
  });

  it("reads numbers and dates a row stores as text, and matches nothing with text that is neither", () => {
    expect(matches({ ...row, quantity: "10", dueDate: "2026-11-06" }, "quantity.10*dueDate.2026-11-06")).toBe(true);
    expect(matches({ ...row, quantity: "ten" }, "quantity.ne.10")).toBe(false);
    expect(matches({ ...row, dueDate: "soon" }, "dueDate.ne.2026-11-06")).toBe(false);
  });

  it("requires every clause by default and any clause with or", () => {
    expect(matches(row, "name.acme*status.CLOSED")).toBe(false);
    expect(matches(row, "name.acme*status.CLOSED", "or")).toBe(true);
    expect(matches(row, "name.other*status.CLOSED", "or")).toBe(false);
  });

  it("matches every row with no clauses", () => {
    expect(matches(row, "", "or")).toBe(true);
    expect(matchesFilters(row, undefined, "and", getters)).toBe(true);
  });
});
