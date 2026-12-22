/**
 * What: the month grid is seven flex columns; day cells are not bordered cards;
 * custom range classNames extend rather than overwrite the range selector hooks.
 * Why: missing week/weekday flex plus a border on every day made the picker
 * look like overlapping bubbles instead of a calendar, and replacing
 * range_start/range_middle/range_end broke day_button range styling.
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { calendarClassNames, RangeCalendar } from "./calendar.js";

afterEach(() => {
  cleanup();
});

describe("calendarClassNames", () => {
  it("lays weekday labels and date rows out as matching flex rows", () => {
    expect(calendarClassNames.weekdays).toMatch(/\bflex\b/);
    expect(calendarClassNames.week).toMatch(/\bflex\b/);
    expect(calendarClassNames.weekday).toMatch(/\bflex-1\b/);
  });

  it("keeps day cells borderless until they are selected", () => {
    expect(calendarClassNames.day_button).not.toMatch(/border-input/);
  });

  it("merges custom range_start, range_middle, and range_end classes with selector hooks", () => {
    const { container } = render(
      <RangeCalendar
        defaultMonth={new Date(2026, 10, 1)}
        selected={{
          from: new Date(2026, 10, 10),
          to: new Date(2026, 10, 12),
        }}
        classNames={{
          range_start: "custom-start",
          range_middle: "custom-mid",
          range_end: "custom-end",
        }}
      />,
    );

    expect(container.querySelector(".range-start.custom-start")).not.toBeNull();
    expect(container.querySelector(".range-middle.custom-mid")).not.toBeNull();
    expect(container.querySelector(".range-end.custom-end")).not.toBeNull();
  });
});
