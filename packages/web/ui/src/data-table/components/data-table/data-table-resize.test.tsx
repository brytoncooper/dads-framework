/**
 * What: on wide screens each ordinary column header has a resize handle; the
 * selection, actions, and "fit" columns have none. Dragging the handle or
 * pressing Left/Right resizes the column in its header and body cells alike,
 * double-clicking puts it back, and nothing done to the handle sorts the
 * column. A named table remembers the widths; an unnamed one does not.
 * Why: readers need to widen a column to read it or narrow one they do not
 * need, and a resize that sorted the list or misaligned the cells would make
 * the table harder to read, not easier.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Button } from "../../../elements/index.js";

import { useDataTable } from "../../hooks/use-data-table.js";
import { DEFAULT_DATA_TABLE_CONFIG } from "../../config/data-table-defaults.js";
import { type ColumnLayoutPart, columnLayoutStorageKey } from "../../lib/column-layout-storage.js";
import { DataTable } from "./data-table.js";
import { DataTableColumnHeader } from "./data-table-column-header.js";
import { DataTableToolbar } from "./data-table-toolbar.js";

type Load = { id: string; ticket: string; status: string };

const LOADS: Load[] = [{ id: "load-1", ticket: "T-1001", status: "Loaded" }];

const COLUMNS: ColumnDef<Load>[] = [
  {
    id: "select",
    cell: () => <input type="checkbox" aria-label="Select" />,
  },
  {
    id: "ticket",
    accessorKey: "ticket",
    meta: { label: "Ticket" },
    header: ({ column }) => <DataTableColumnHeader column={column} label="Ticket" />,
  },
  {
    id: "status",
    accessorKey: "status",
    header: "Status",
    meta: { label: "Status" },
  },
  { id: "badge", header: "Badge", meta: { width: "fit" }, cell: () => "New" },
  {
    id: "actions",
    cell: () => <Button type="button">Void Ticket</Button>,
  },
];

const TABLE_ID = "loads-resize-under-test";
const SIZING_KEY = storageKeyOf("column-sizing");
const PINNING_KEY = storageKeyOf("column-pinning");

function storageKeyOf(part: ColumnLayoutPart): string {
  return columnLayoutStorageKey(DEFAULT_DATA_TABLE_CONFIG.storageKeyPrefix, TABLE_ID, part);
}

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

/** jsdom has no PointerEvent; this one carries the pointer fields React reads. */
class PointerEventStub extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}

function installPointerEvent(): void {
  const view = document.defaultView;
  if (view === null) throw new Error("jsdom has no window");
  Object.defineProperty(view, "PointerEvent", {
    configurable: true,
    writable: true,
    value: PointerEventStub,
  });
}

function LoadsTable({ tableId }: { readonly tableId?: string }) {
  const { table, state } = useDataTable({
    data: LOADS,
    columns: COLUMNS,
    pageCount: 1,
    ...(tableId === undefined ? {} : { tableId }),
  });
  return (
    <>
      <output aria-label="Sort">{JSON.stringify(state.sort)}</output>
      <DataTable table={table}>
        <DataTableToolbar table={table} />
      </DataTable>
    </>
  );
}

function resizeHandle(columnLabel: string): HTMLElement {
  return screen.getByRole("separator", {
    name: `Resize ${columnLabel} Column`,
  });
}

function ticketCells(): { header: HTMLElement; cell: HTMLElement } {
  return {
    header: screen.getByRole("columnheader", { name: "Ticket" }),
    cell: screen.getByRole("cell", { name: "T-1001" }),
  };
}

function sortReadout(): string | null {
  return screen.getByRole("status", { name: "Sort" }).textContent;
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
  installPointerEvent();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe("DataTable column resizing", () => {
  it("offers a handle only on columns a reader may resize", () => {
    render(<LoadsTable tableId={TABLE_ID} />);

    expect(screen.getAllByRole("separator").map((handle) => handle.getAttribute("title"))).toEqual([
      "Resize Ticket Column",
      "Resize Status Column",
    ]);
    const handle = resizeHandle("Ticket");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.tabIndex).toBe(0);
  });

  it("keeps the handle's label out of the column header's name without shadowing form labels", () => {
    render(
      <>
        <LoadsTable tableId={TABLE_ID} />
        <label htmlFor="status-field">Status</label>
        <input id="status-field" />
      </>,
    );

    expect(screen.getByRole("columnheader", { name: "Status" })).toBeDefined();
    expect(ticketCells().header.textContent).toBe("Ticket");
    expect(screen.getByLabelText("Status").id).toBe("status-field");
  });

  it("resizes header and body cells together with the arrow keys", () => {
    render(<LoadsTable tableId={TABLE_ID} />);

    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowRight" });
    for (const cell of Object.values(ticketCells())) {
      expect(cell.style.width).toBe("166px");
      expect(cell.style.minWidth).toBe("166px");
      expect(cell.style.maxWidth).toBe("166px");
    }

    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowLeft" });
    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowLeft" });
    expect(ticketCells().header.style.width).toBe("134px");
    expect(ticketCells().cell.style.width).toBe("134px");
    expect(resizeHandle("Ticket").getAttribute("aria-valuenow")).toBe("134");
  });

  it("follows a pointer drag and never goes below the minimum width", () => {
    render(<LoadsTable tableId={TABLE_ID} />);
    const handle = resizeHandle("Ticket");

    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 7 });
    fireEvent.pointerMove(handle, { clientX: 340, pointerId: 7 });
    expect(ticketCells().header.style.width).toBe("190px");
    expect(ticketCells().cell.style.width).toBe("190px");

    fireEvent.pointerMove(handle, { clientX: 0, pointerId: 7 });
    fireEvent.pointerUp(handle, { clientX: 0, pointerId: 7 });
    expect(ticketCells().header.style.width).toBe("80px");
    expect(ticketCells().cell.style.width).toBe("80px");
  });

  it("resizes only the dragged column without freezing siblings or shrinking the table below 100%", () => {
    const { container } = render(<LoadsTable tableId={TABLE_ID} />);
    const table = container.querySelector("table");
    expect(table?.className).toContain("min-w-full");

    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowRight" });

    const status = screen.getByRole("columnheader", { name: "Status" });
    expect(status.style.maxWidth).toBe("");
    expect(table?.className).toContain("min-w-full");
    expect(table?.className).not.toContain("w-max");
  });

  it("remembers only the dragged column's width once the pointer has moved", () => {
    render(<LoadsTable tableId={TABLE_ID} />);
    const handle = resizeHandle("Ticket");

    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 7 });
    fireEvent.pointerMove(handle, { clientX: 340, pointerId: 7 });
    fireEvent.pointerUp(handle, { clientX: 340, pointerId: 7 });

    expect(JSON.parse(window.localStorage.getItem(SIZING_KEY) ?? "{}")).toEqual({ ticket: 190 });
  });

  it("does not freeze or remember anything when the pointer never moves", () => {
    const { container } = render(<LoadsTable tableId={TABLE_ID} />);
    const handle = resizeHandle("Ticket");

    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 7 });
    fireEvent.pointerUp(handle, { clientX: 300, pointerId: 7 });

    expect(window.localStorage.getItem(SIZING_KEY)).toBe(null);
    const table = container.querySelector("table");
    expect(table?.className).toContain("w-full");
    expect(table?.className).not.toContain("w-max");
    expect(screen.getByRole("columnheader", { name: "Status" }).style.maxWidth).toBe("");
  });

  it("does not freeze or remember anything when an unresized column is double-clicked", () => {
    const { container } = render(<LoadsTable tableId={TABLE_ID} />);
    const handle = resizeHandle("Ticket");

    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 7 });
    fireEvent.pointerUp(handle, { clientX: 300, pointerId: 7 });
    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 7 });
    fireEvent.pointerUp(handle, { clientX: 300, pointerId: 7 });
    fireEvent.doubleClick(handle);

    expect(window.localStorage.getItem(SIZING_KEY)).toBe(null);
    expect(container.querySelector("table")?.className).not.toContain("w-max");
  });

  it("puts a column back to its default width on double-click", () => {
    render(<LoadsTable tableId={TABLE_ID} />);
    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowRight" });

    fireEvent.doubleClick(resizeHandle("Ticket"));

    const { header, cell } = ticketCells();
    expect(header.style.width).toBe("150px");
    expect(header.style.minWidth).toBe("80px");
    expect(header.style.maxWidth).toBe("");
    expect(cell.style.maxWidth).toBe("");
    expect(cell.style.maxWidth).toBe("");
  });

  it("never sorts the column from the handle or the click that ends a drag", async () => {
    render(<LoadsTable tableId={TABLE_ID} />);
    const handle = resizeHandle("Ticket");
    const sortButton = screen.getByRole("button", { name: "Ticket" });

    fireEvent.pointerDown(handle, { button: 0, clientX: 300 });
    fireEvent.mouseDown(handle);
    fireEvent.pointerUp(handle, { clientX: 320 });
    fireEvent.click(handle);
    fireEvent.click(sortButton);
    fireEvent.doubleClick(handle);
    expect(sortReadout()).toBe("[]");

    await act(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        }),
    );
    fireEvent.click(sortButton);
    expect(sortReadout()).toBe('[{"id":"ticket","desc":false}]');
  });

  it("remembers a named table's widths across a remount", () => {
    const { unmount } = render(<LoadsTable tableId={TABLE_ID} />);
    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowRight" });

    expect(JSON.parse(window.localStorage.getItem(SIZING_KEY) ?? "{}")).toEqual({ ticket: 166 });

    unmount();
    render(<LoadsTable tableId={TABLE_ID} />);
    expect(ticketCells().header.style.width).toBe("166px");
    expect(ticketCells().cell.style.width).toBe("166px");
  });

  it("keeps an unnamed table's widths for this visit only", () => {
    const { unmount } = render(<LoadsTable />);
    fireEvent.keyDown(resizeHandle("Ticket"), { key: "ArrowRight" });
    expect(ticketCells().header.style.width).toBe("166px");
    expect(window.localStorage.length).toBe(0);

    unmount();
    render(<LoadsTable />);
    expect(ticketCells().header.style.width).toBe("150px");
  });

  it("resets every width from the Settings menu", () => {
    window.localStorage.setItem(SIZING_KEY, JSON.stringify({ ticket: 240, status: 90 }));
    render(<LoadsTable tableId={TABLE_ID} />);
    expect(ticketCells().header.style.width).toBe("240px");

    fireEvent.keyDown(screen.getByRole("button", { name: "Settings" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset Layout" }));

    expect(ticketCells().header.style.width).toBe("150px");
    expect(screen.getByRole("columnheader", { name: "Status" }).style.width).toBe("150px");
    expect(JSON.parse(window.localStorage.getItem(SIZING_KEY) ?? "{}")).toEqual({});
  });

  it("lets the reader pin a column left, remembers it across remount, and resets it from the Settings menu", () => {
    const { unmount } = render(<LoadsTable tableId={TABLE_ID} />);
    const pinButton = screen.getByRole("button", { name: "Pin Status Column" });

    fireEvent.click(pinButton);

    expect(JSON.parse(window.localStorage.getItem(PINNING_KEY) ?? "{}")).toEqual({
      left: ["select", "ticket", "status"],
      right: ["actions"],
    });

    unmount();
    render(<LoadsTable tableId={TABLE_ID} />);
    expect(screen.getByRole("button", { name: "Unpin Status Column" })).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("button", { name: "Settings" }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset Layout" }));

    expect(screen.getByRole("button", { name: "Pin Status Column" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpin Ticket Column" })).toBeTruthy();
    expect(window.localStorage.getItem(PINNING_KEY)).toBe("");
  });
});
