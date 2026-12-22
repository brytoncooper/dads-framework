/**
 * What: DatePicker and DateRangePicker survive invalid Date inputs, preserve
 * half-open `to`-only ranges on day click, and expose labels on an ARIA group.
 * Why: react-day-picker throws RangeError on invalid Dates and wipes
 * `{ from: undefined, to }` ranges to undefined on any click.
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DatePicker, DateRangePicker } from "./date-picker.js";

afterEach(() => {
  cleanup();
});

describe("DatePicker", () => {
  it("ignores an invalid Date instead of crashing react-day-picker", () => {
    const onSelect = vi.fn();
    render(<DatePicker selected={new Date("not-a-date")} label="Order date" onSelect={onSelect} />);

    const group = screen.getByRole("group", { name: "Order date" });
    expect(group).toBeTruthy();
  });
});

describe("DateRangePicker", () => {
  it("ignores invalid Date endpoints without throwing", () => {
    const onSelect = vi.fn();
    render(
      <DateRangePicker
        selected={{ from: new Date("bad"), to: new Date("also-bad") }}
        aria-label="Created range"
        onSelect={onSelect}
      />,
    );

    const group = screen.getByRole("group", { name: "Created range" });
    expect(group).toBeTruthy();
  });

  it("completes a half-open to-only range when clicking a day before or after to", () => {
    const onSelect = vi.fn();
    const to = new Date(2026, 10, 20);
    render(<DateRangePicker selected={{ to }} onSelect={onSelect} />);

    fireEvent.click(screen.getByRole("button", { name: /November 10/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      from: new Date(2026, 10, 10),
      to,
    });

    fireEvent.click(screen.getByRole("button", { name: /November 25/ }));
    expect(onSelect).toHaveBeenLastCalledWith({
      from: to,
      to: new Date(2026, 10, 25),
    });

    fireEvent.click(screen.getByRole("button", { name: /November 20/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ from: to, to });
  });
});
