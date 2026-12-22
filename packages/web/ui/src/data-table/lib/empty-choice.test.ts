/**
 * What: a multi-select's opt-in empty choice ("Unassigned") is exclusive with
 * the column's values, reads back from an `isEmpty` filter, and becomes one
 * `isEmpty` filter on the way out — never a stand-in value.
 * Why: the filter grammar carries one operator per column, so "has none" and
 * "is one of these" cannot share a clause; mixing them would silently drop one
 * side, and the stand-in string must never reach the URL or the server.
 */
import { describe, expect, it } from "vitest";

import {
  EMPTY_CHOICE_VALUE,
  fromEmptyChoiceTableValue,
  toEmptyChoiceTableValue,
  toggleEmptyChoiceSelection,
} from "./empty-choice.js";

describe("toggleEmptyChoiceSelection", () => {
  it("picks the empty choice alone, clearing any values", () => {
    expect(toggleEmptyChoiceSelection(["PIT_1", "PIT_2"], EMPTY_CHOICE_VALUE)).toEqual([EMPTY_CHOICE_VALUE]);
    expect(toggleEmptyChoiceSelection([], EMPTY_CHOICE_VALUE)).toEqual([EMPTY_CHOICE_VALUE]);
  });

  it("unpicks the empty choice when it is pressed again", () => {
    expect(toggleEmptyChoiceSelection([EMPTY_CHOICE_VALUE], EMPTY_CHOICE_VALUE)).toEqual([]);
  });

  it("replaces the empty choice with the value pressed", () => {
    expect(toggleEmptyChoiceSelection([EMPTY_CHOICE_VALUE], "PIT_1")).toEqual(["PIT_1"]);
  });

  it("toggles values as a plain multi-select otherwise", () => {
    expect(toggleEmptyChoiceSelection(["PIT_1"], "PIT_2")).toEqual(["PIT_1", "PIT_2"]);
    expect(toggleEmptyChoiceSelection(["PIT_1", "PIT_2"], "PIT_1")).toEqual(["PIT_2"]);
  });
});

describe("toEmptyChoiceTableValue", () => {
  it("reads an isEmpty filter as the empty choice", () => {
    expect(toEmptyChoiceTableValue({ operator: "isEmpty", value: [""] })).toEqual([EMPTY_CHOICE_VALUE]);
  });

  it("passes any other filter's values through", () => {
    expect(toEmptyChoiceTableValue({ operator: "inArray", value: ["PIT_1"] })).toEqual(["PIT_1"]);
    expect(toEmptyChoiceTableValue({ operator: "isNotEmpty", value: [""] })).toEqual([""]);
  });
});

describe("fromEmptyChoiceTableValue", () => {
  it("turns the empty choice alone into an isEmpty filter with no value", () => {
    expect(fromEmptyChoiceTableValue([EMPTY_CHOICE_VALUE], undefined)).toEqual({
      operator: "isEmpty",
      value: "",
    });
  });

  it("sends values after an isEmpty back to the column's default operator", () => {
    expect(fromEmptyChoiceTableValue(["PIT_1"], "isEmpty")).toEqual({
      operator: undefined,
      value: ["PIT_1"],
    });
  });

  it("keeps an operator the reader chose elsewhere for plain values", () => {
    expect(fromEmptyChoiceTableValue(["PIT_1"], "notInArray")).toEqual({
      operator: "notInArray",
      value: ["PIT_1"],
    });
  });

  it("never lets the stand-in value out alongside real values", () => {
    expect(fromEmptyChoiceTableValue([EMPTY_CHOICE_VALUE, "PIT_1"], undefined)).toEqual({
      operator: undefined,
      value: ["PIT_1"],
    });
  });
});
