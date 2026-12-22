/**
 * What: a column can limit the operators its filter UI offers through
 * `meta.operators`; a column that sets nothing offers its variant's full list.
 * Why: when a list's server filter field applies an operator allowlist, the UI
 * must be able to offer only operators the server will accept.
 */
import { describe, expect, it } from "vitest";

import { dataTableConfig } from "../config/data-table.js";
import { getDefaultFilterOperator, getFilterOperators } from "./data-table.js";

describe("filter operators a column offers", () => {
  it("offers the variant's full list when the column sets no operators", () => {
    expect(getFilterOperators("date")).toEqual(dataTableConfig.dateOperators);
    expect(getFilterOperators("text")).toEqual(dataTableConfig.textOperators);
    expect(getDefaultFilterOperator("text")).toBe("iLike");
    expect(getDefaultFilterOperator("date")).toBe(dataTableConfig.dateOperators[0].value);
  });

  it("narrows the offered operators to the listed ones, in the variant's order", () => {
    const offered = getFilterOperators("text", ["eq", "iLike"]);

    expect(offered.map((operator) => operator.value)).toEqual(["iLike", "eq"]);
  });

  it("ignores listed operators the variant does not support", () => {
    const offered = getFilterOperators("boolean", ["eq", "lt"]);

    expect(offered.map((operator) => operator.value)).toEqual(["eq"]);
  });

  it("defaults a new filter to the first offered operator", () => {
    expect(getDefaultFilterOperator("text", ["eq", "ne"])).toBe("eq");
  });

  it("falls back to the variant's usual default when no listed operator fits", () => {
    expect(getDefaultFilterOperator("text", ["lt"])).toBe("iLike");
  });

  it("never defaults a list-valued filter to a single-value operator", () => {
    expect(getDefaultFilterOperator("multiSelect", ["eq"])).toBe("inArray");
    expect(getDefaultFilterOperator("multiSelect", ["notInArray"])).toBe("notInArray");
  });
});
