/**
 * What: header filter popovers behave as one set per table. Opening one closes
 * the others; a date range stays open until both ends are picked; a
 * multi-select stays open while several values are toggled; the popover's
 * option checkboxes are the larger, bordered, bold-check style.
 * Why: a popover that snapped shut on its first pick (the columns rebuild
 * when a filter applies, remounting the header) made multi-value and range
 * filters impossible to use, and two open popovers fought for the screen.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { useDataTable } from "../../hooks/use-data-table.js";
import type { DataTableState } from "../../lib/data-table-search-params.js";
import { DataTable } from "./data-table.js";
import { DataTableColumnHeader } from "./data-table-column-header.js";
import { DataTableToolbar } from "./data-table-toolbar.js";

type Order = { id: string; customer: string; createdAt: string };

const ORDERS: Order[] = [
  { id: "1", customer: "Acme", createdAt: "2026-11-01" },
  { id: "2", customer: "Globex", createdAt: "2026-11-02" },
];

const EMPTY_STATE: DataTableState = {
  page: 1,
  perPage: 10,
  sort: [],
  filters: [],
  joinOperator: "and",
};

/** The option list measures itself in browsers; jsdom has no observer. */
class ResizeObserverStub {
  observe(): undefined {
    return undefined;
  }
  unobserve(): undefined {
    return undefined;
  }
  disconnect(): undefined {
    return undefined;
  }
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

function OrdersTable({
  onStateChange,
  dateFilterDefaultMode,
  initialState = EMPTY_STATE,
  showToolbar = false,
}: {
  readonly onStateChange?: (state: DataTableState) => void;
  readonly dateFilterDefaultMode?: "single" | "window";
  readonly initialState?: DataTableState;
  readonly showToolbar?: boolean;
}) {
  const [state, setState] = React.useState(initialState);
  // Rebuilt whenever the filters change, like a page whose column options
  // follow its data: every header remounts when a filter applies.
  const filterCount = state.filters.length;
  const columns = React.useMemo<ColumnDef<Order>[]>(
    () => [
      {
        id: "customer",
        accessorKey: "customer",
        enableColumnFilter: true,
        meta: {
          label: "Customer",
          placeholder: `${filterCount} applied`,
          variant: "multiSelect",
          options: [
            { label: "Acme", value: "Acme" },
            { label: "Globex", value: "Globex" },
          ],
        },
        header: ({ column }) => <DataTableColumnHeader column={column} label="Customer" />,
      },
      {
        id: "createdAt",
        accessorKey: "createdAt",
        enableColumnFilter: true,
        meta: {
          label: "Created",
          variant: "dateRange",
          ...(dateFilterDefaultMode === undefined ? {} : { dateFilterDefaultMode }),
        },
        header: ({ column }) => <DataTableColumnHeader column={column} label="Created" />,
      },
    ],
    [dateFilterDefaultMode, filterCount],
  );
  const { table } = useDataTable({
    data: ORDERS,
    columns,
    pageCount: 1,
    state,
    filterInHeader: true,
    onStateChange: (next) => {
      setState(next);
      onStateChange?.(next);
    },
  });
  return <DataTable table={table}>{showToolbar ? <DataTableToolbar table={table} /> : null}</DataTable>;
}

function filterTrigger(columnLabel: string): HTMLElement {
  return screen.getByRole("button", { name: `${columnLabel} filter value` });
}

/**
 * A real click is pointerdown, then click. The pointerdown is what makes an
 * open popover treat the press as "outside" and ask to close; a bare
 * `fireEvent.click` skips it. (`user-event` is not a dependency here.)
 */
function clickLikeAUser(element: HTMLElement): void {
  fireEvent.pointerDown(element);
  fireEvent.mouseDown(element);
  fireEvent.pointerUp(element);
  fireEvent.mouseUp(element);
  fireEvent.click(element);
}

function openPopovers(): HTMLElement[] {
  return screen.queryAllByRole("dialog");
}

function calendarGrid(): HTMLElement {
  return screen.getByRole("grid");
}

function calendarDayButton(day: number): HTMLElement {
  const buttons = Array.from(calendarGrid().querySelectorAll("button"));
  const insideMonth = buttons.find(
    (button) => button.textContent.trim() === String(day) && button.closest("[data-outside]") === null,
  );
  if (insideMonth === undefined) {
    throw new Error(`No in-month calendar day button found for day ${day}`);
  }
  return insideMonth;
}

function isCalendarDaySelected(day: number): boolean {
  return calendarDayButton(day).closest("[data-selected='true']") !== null;
}

describe("column filter popovers", () => {
  it("closes the open popover when another one opens", () => {
    render(<OrdersTable />);

    fireEvent.click(filterTrigger("Customer"));
    expect(openPopovers()).toHaveLength(1);
    expect(screen.getByPlaceholderText(/search customer/i)).toBeDefined();

    fireEvent.click(filterTrigger("Created"));
    expect(openPopovers()).toHaveLength(1);
    expect(screen.queryByPlaceholderText(/search customer/i)).toBeNull();
    expect(calendarGrid()).toBeDefined();
    expect(document.querySelector('input[type="date"]')).toBeNull();
  });

  it("buffers date window clicks locally and commits once on Apply", () => {
    const onStateChange = vi.fn<(state: DataTableState) => void>();
    render(<OrdersTable onStateChange={onStateChange} />);
    fireEvent.click(filterTrigger("Created"));

    expect(calendarGrid()).toBeDefined();
    expect(document.querySelector('input[type="date"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Date Window" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(calendarDayButton(10));
    expect(openPopovers()).toHaveLength(1);
    expect(onStateChange).not.toHaveBeenCalled();

    fireEvent.click(calendarDayButton(15));
    expect(openPopovers()).toHaveLength(1);
    expect(onStateChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Apply · 6 Days/ }));
    expect(openPopovers()).toHaveLength(0);
    expect(onStateChange).toHaveBeenCalledTimes(1);

    const state = onStateChange.mock.lastCall?.[0];
    const value = state?.filters[0]?.value;
    expect(state?.filters[0]?.id).toBe("createdAt");
    expect(Array.isArray(value)).toBe(true);
    if (!Array.isArray(value)) throw new Error("Expected date tuple");
    expect(value).toHaveLength(2);
    expect(Number(value[1])).toBeGreaterThan(Number(value[0]));
  });

  it("supports filtering to a single day without clearing on repeat click and collapses the chip label", () => {
    const onStateChange = vi.fn<(state: DataTableState) => void>();
    render(<OrdersTable onStateChange={onStateChange} dateFilterDefaultMode="single" showToolbar />);
    fireEvent.click(filterTrigger("Created"));

    expect(screen.getByRole("button", { name: "Single Date" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(calendarDayButton(10));
    fireEvent.click(calendarDayButton(10));
    expect(isCalendarDaySelected(10)).toBe(true);
    fireEvent.click(calendarDayButton(15));
    expect(isCalendarDaySelected(15)).toBe(true);
    expect(isCalendarDaySelected(10)).toBe(false);
    expect(onStateChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Apply · 1 Day/ }));
    expect(openPopovers()).toHaveLength(0);
    expect(onStateChange).toHaveBeenCalledTimes(1);

    const state = onStateChange.mock.lastCall?.[0];
    const value = state?.filters[0]?.value;
    expect(Array.isArray(value)).toBe(true);
    if (!Array.isArray(value)) throw new Error("Expected date tuple");
    const from = new Date(Number(value[0]));
    const to = new Date(Number(value[1]));
    expect(from.toDateString()).toBe(to.toDateString());
    expect(to.getTime()).toBeGreaterThan(from.getTime());

    // Toolbar chip should collapse a single day to one date, never "date - date".
    const chipRemove = screen.getByRole("button", {
      name: /Remove Created:/,
    });
    expect(chipRemove.getAttribute("aria-label")).not.toContain(" - ");
  });

  it("keeps calendar selection controlled when starting a new window or clearing uncommitted draft", () => {
    render(<OrdersTable />);
    fireEvent.click(filterTrigger("Created"));

    fireEvent.click(calendarDayButton(10));
    fireEvent.click(calendarDayButton(15));
    expect(isCalendarDaySelected(10)).toBe(true);
    expect(isCalendarDaySelected(15)).toBe(true);

    // A third click starts a fresh window rather than extending the prior one.
    fireEvent.click(calendarDayButton(20));
    expect(isCalendarDaySelected(20)).toBe(true);
    expect(isCalendarDaySelected(10)).toBe(false);
    expect(isCalendarDaySelected(15)).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(isCalendarDaySelected(20)).toBe(false);
  });

  it("labels a half-open committed range as On or after instead of 1 day", () => {
    const start = new Date(2026, 10, 10, 0, 0, 0, 0).getTime();
    render(
      <OrdersTable
        initialState={{
          ...EMPTY_STATE,
          filters: [{ id: "createdAt", value: [String(start), ""] }],
        }}
      />,
    );
    fireEvent.click(filterTrigger("Created"));

    expect(screen.getByText("On or after")).toBeDefined();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Apply · 1 Day/ })).toBeNull();
  });

  it("discards uncommitted date clicks on Cancel without updating table state", () => {
    const onStateChange = vi.fn<(state: DataTableState) => void>();
    render(<OrdersTable onStateChange={onStateChange} />);
    fireEvent.click(filterTrigger("Created"));

    fireEvent.click(calendarDayButton(10));
    fireEvent.click(calendarDayButton(12));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(openPopovers()).toHaveLength(0);
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it("opens the clicked popover with one click while another is open", async () => {
    render(<OrdersTable />);

    clickLikeAUser(filterTrigger("Customer"));
    expect(screen.getByPlaceholderText(/search customer/i)).toBeDefined();

    clickLikeAUser(filterTrigger("Created"));
    expect(openPopovers()).toHaveLength(1);
    expect(calendarGrid()).toBeDefined();
    expect(screen.queryByPlaceholderText(/search customer/i)).toBeNull();

    // The closing popover hands focus back to its own trigger as it unmounts.
    // That must not read as an outside focus and dismiss the one just opened.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(openPopovers()).toHaveLength(1);
    expect(calendarGrid()).toBeDefined();
  });

  it("keeps a multi-select open while several values are toggled, applying each as it is toggled", () => {
    const onStateChange = vi.fn();
    render(<OrdersTable onStateChange={onStateChange} />);
    fireEvent.click(filterTrigger("Customer"));

    fireEvent.click(screen.getByRole("option", { name: /Acme/ }));
    expect(openPopovers()).toHaveLength(1);
    fireEvent.click(screen.getByRole("option", { name: /Globex/ }));
    expect(openPopovers()).toHaveLength(1);

    expect(onStateChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: [
          expect.objectContaining({
            id: "customer",
            value: ["Acme", "Globex"],
          }),
        ],
      }),
    );
  });

  it("draws option checkboxes large, bordered, on the theme background, with a bold check", () => {
    render(<OrdersTable />);
    fireEvent.click(filterTrigger("Customer"));
    fireEvent.click(screen.getByRole("option", { name: /Acme/ }));

    const boxes = document.querySelectorAll('[data-slot="data-table-filter-checkbox"]');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) {
      expect(box.className).toContain("size-5");
      expect(box.className).toContain("border-2");
      expect(box.className).toContain("bg-background");
      expect(box.className).not.toContain("bg-primary");
    }
    expect(boxes[0]?.getAttribute("data-state")).toBe("checked");
    expect(boxes[0]?.querySelector("svg")?.getAttribute("stroke-width")).toBe("3.5");
  });
});
