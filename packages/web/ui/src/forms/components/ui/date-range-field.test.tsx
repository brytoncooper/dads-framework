/**
 * What: a date range is one named group holding a visibly labeled start day
 * and end day, neither of which limits what the other can pick.
 * Why: a reader must tell start from end at a glance, and opening the end
 * day by mistake must not silently grey out every earlier day — a reversed
 * range is allowed and explained by the caller instead.
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DateRangeField, type DateRange } from "./date-range-field.js";

afterEach(cleanup);

function renderRange(value: DateRange, extra: { invalid?: boolean; errorId?: string } = {}) {
  const onChange = vi.fn();
  render(
    <DateRangeField
      label="Date Range"
      startLabel="Start Date"
      endLabel="End Date"
      value={value}
      onChange={onChange}
      {...extra}
    />,
  );
  return onChange;
}

describe("DateRangeField", () => {
  it("names one group and both of its days", () => {
    renderRange({ start: "2026-11-10", end: "2026-11-11" });

    expect(screen.getByRole("group", { name: "Date Range" })).toBeTruthy();
    expect(screen.getByLabelText("Start Date")).toHaveProperty("value", "2026-11-10");
    expect(screen.getByLabelText("End Date")).toHaveProperty("value", "2026-11-11");
  });

  it("shows a visible label above each day", () => {
    renderRange({ start: "2026-11-10", end: "2026-11-11" });

    const startLabel = screen.getByText("Start Date");
    const endLabel = screen.getByText("End Date");
    expect(startLabel.tagName).toBe("LABEL");
    expect(endLabel.tagName).toBe("LABEL");
    expect(startLabel.className).not.toContain("sr-only");
    expect(endLabel.className).not.toContain("sr-only");
  });

  it("lets either day be picked freely from a one-day range", () => {
    const onChange = renderRange({ start: "2026-11-10", end: "2026-11-10" });

    const start = screen.getByLabelText("Start Date");
    const end = screen.getByLabelText("End Date");
    expect(start.getAttribute("max")).toBeNull();
    expect(end.getAttribute("min")).toBeNull();

    fireEvent.change(end, { target: { value: "2026-11-01" } });
    expect(onChange).toHaveBeenLastCalledWith({
      start: "2026-11-10",
      end: "2026-11-01",
    });
  });

  it("reports each day's edit with the other day kept", () => {
    const onChange = renderRange({ start: "2026-11-10", end: "2026-11-12" });

    fireEvent.change(screen.getByLabelText("End Date"), {
      target: { value: "2026-11-14" },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      start: "2026-11-10",
      end: "2026-11-14",
    });
    fireEvent.change(screen.getByLabelText("Start Date"), {
      target: { value: "" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ start: "", end: "2026-11-12" });
  });

  it("marks an invalid range and points to its message", () => {
    renderRange({ start: "2026-11-12", end: "2026-11-10" }, { invalid: true, errorId: "range-error" });

    const group = screen.getByRole("group", { name: "Date Range" });
    expect(group.getAttribute("aria-invalid")).toBe("true");
    expect(group.getAttribute("aria-describedby")).toBe("range-error");
    for (const name of ["Start Date", "End Date"]) {
      const day = screen.getByLabelText(name);
      expect(day.getAttribute("aria-invalid")).toBe("true");
      expect(day.getAttribute("aria-describedby")).toBe("range-error");
      expect(day.className).toContain("aria-invalid:border-destructive");
    }
  });
});
