/**
 * What: opening the Settings menu leaves the page as it was (no scroll lock,
 * no blocked pointer, nothing hidden from assistive tech), and a column hidden
 * from the menu stays hidden for the named table until the reader ticks it
 * back or chooses Reset Layout in the menu.
 * Why: a modal menu locks page scroll, the scrollbar disappears, and the
 * table slides sideways the moment the reader reaches for Settings.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDataTable } from "../../hooks/use-data-table.js";
import { DataTable } from "./data-table.js";
import { DataTableToolbar } from "./data-table-toolbar.js";

type Load = {
  id: string;
  ticket: string;
  customer: string;
  carrier: string;
};

const LOADS: Load[] = [
  {
    id: "load-1",
    ticket: "T-1001",
    customer: "North Mill",
    carrier: "Prairie Freight",
  },
];

const COLUMNS: ColumnDef<Load>[] = [
  {
    id: "ticket",
    accessorKey: "ticket",
    header: "Ticket",
    meta: { label: "Ticket" },
  },
  {
    id: "customer",
    accessorKey: "customer",
    header: "Customer",
    meta: { label: "Customer" },
  },
  {
    id: "carrier",
    accessorKey: "carrier",
    header: "Carrier",
    meta: { label: "Carrier" },
  },
];

const TABLE_ID = "columns-menu-under-test";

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

function LoadsTable() {
  const { table } = useDataTable({
    data: LOADS,
    columns: COLUMNS,
    pageCount: 1,
    tableId: TABLE_ID,
  });
  return (
    <DataTable table={table}>
      <DataTableToolbar table={table} />
    </DataTable>
  );
}

/** Opens the menu whether or not its button counts hidden columns. */
function openSettingsMenu(): void {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Settings/ }), {
    key: "Enter",
  });
}

function headerNames(): string[] {
  return screen.getAllByRole("columnheader", { hidden: true }).map((header) => header.textContent);
}

beforeEach(() => {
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

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("DataTable Settings menu", () => {
  it("draws a quiet Settings button and opens without locking the page", () => {
    const { container } = render(<LoadsTable />);
    const settingsButton = screen.getByRole("button", { name: "Settings" });
    expect(settingsButton.className).toContain("bg-transparent");
    openSettingsMenu();

    expect(screen.getByRole("menu")).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Reset Layout" }).getAttribute("aria-disabled")).toBe("true");
    expect(document.body.style.pointerEvents).not.toBe("none");
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(container.closest("[aria-hidden='true']")).toBeNull();
    expect(screen.getByRole("table")).toBeDefined();
  });

  it("keeps a column hidden after a remount and restores it from the menu", () => {
    const { unmount } = render(<LoadsTable />);
    openSettingsMenu();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Carrier" }));
    expect(headerNames()).not.toContain("Carrier");

    unmount();
    render(<LoadsTable />);
    expect(headerNames()).not.toContain("Carrier");

    openSettingsMenu();
    const carrier = screen.getByRole("menuitemcheckbox", { name: "Carrier" });
    expect(carrier.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(carrier);

    expect(headerNames()).toContain("Carrier");
  });

  it("shows a visible middot separator alongside the hidden column count while preserving its accessible name", () => {
    render(<LoadsTable />);
    openSettingsMenu();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Carrier" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Customer" }));

    const settingsButton = screen.getByRole("button", { name: "Settings, 2 Hidden" });
    const badge = settingsButton.querySelector("[data-slot='data-table-columns-hidden-count']");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("·2 Hidden");
    expect(badge?.className).not.toContain("content-");
    const separator = badge?.querySelector("span[aria-hidden='true']");
    expect(separator?.textContent).toBe("·");
  });

  it("restores every hidden column from Reset Layout", () => {
    render(<LoadsTable />);
    openSettingsMenu();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Carrier" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Customer" }));
    expect(headerNames()).not.toContain("Customer");

    fireEvent.click(screen.getByRole("menuitem", { name: "Reset Layout" }));

    expect(headerNames()).toContain("Carrier");
    expect(headerNames()).toContain("Customer");
  });
});
