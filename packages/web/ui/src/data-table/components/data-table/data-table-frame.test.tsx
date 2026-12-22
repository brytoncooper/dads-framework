/**
 * What: how the table frames its rows. By default the page scrolls vertically;
 * under `fillsViewport` the rows scroll inside a bounded frame with the header
 * and paginator in view. The toolbar is the frame's top bar on wide screens
 * and sits above the cards on phones. A table that hides a column always says
 * so somewhere, and a toolbar with nothing to draw leaves no empty band.
 * Why: a reader must always be able to reach every row and every hidden
 * column, and a page keeps the plain frame until it asks for another.
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDataTable } from "../../hooks/use-data-table.js";
import type { DataTableState } from "../../lib/data-table-search-params.js";
import { DataTable } from "./data-table.js";
import { DataTableSearchInput } from "./data-table-search-input.js";
import { DataTableSkeleton } from "./data-table-skeleton.js";
import { DataTableToolbar } from "./data-table-toolbar.js";

import {
  COLUMNS,
  ExampleTable,
  installResizeObserver,
  ROWS,
  UNFILTERED_STATE,
} from "./test-support/data-table-test-fixture.js";
import { stubViewport } from "./test-support/data-table-width-test-fixture.js";

beforeEach(() => {
  installResizeObserver();
  stubViewport({ phone: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** One element's classes as a list, so a check matches whole class names. */
function classesOf(element: Element | null | undefined): string[] {
  return element?.className.split(/\s+/) ?? [];
}

function findSlot(container: HTMLElement, slot: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
}

function getSlot(container: HTMLElement, slot: string): HTMLElement {
  const element = findSlot(container, slot);
  if (element === null) throw new Error(`Expected a ${slot}.`);
  return element;
}

function comesBefore(first: Node, second: Node): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe("DataTable vertical scrolling", () => {
  it("scrolls only sideways by default, leaving vertical scrolling to the page", () => {
    const { container } = render(<ExampleTable />);

    const scroller = getSlot(container, "table-container");
    expect(classesOf(scroller)).toContain("overflow-x-auto");
    expect(classesOf(scroller)).not.toContain("overflow-auto");
    expect(container.querySelector("[data-fills-viewport]")).toBeNull();
    expect(classesOf(findSlot(container, "table-header"))).not.toContain("sticky");
  });

  it("under fillsViewport hugs short tables, scrolls tall ones under a stuck header, and keeps a height floor", () => {
    const { container, rerender } = render(<ExampleTable fillsViewport />);

    const root = screen.getByTestId("example-table");
    expect(root.hasAttribute("data-fills-viewport")).toBe(true);
    expect(classesOf(root)).toEqual(expect.arrayContaining(["min-h-60", "flex-1"]));

    const content = getSlot(container, "data-table-content");
    expect(classesOf(content)).toEqual(expect.arrayContaining(["min-h-0", "flex-col"]));
    expect(classesOf(content)).not.toContain("flex-1");

    const scroller = getSlot(container, "table-container");
    expect(classesOf(scroller)).toEqual(expect.arrayContaining(["overflow-auto", "min-h-0"]));
    expect(classesOf(scroller)).not.toContain("flex-1");
    expect(classesOf(findSlot(container, "table-header"))).toEqual(expect.arrayContaining(["sticky", "top-0"]));

    const pagination = getSlot(container, "data-table-pagination");
    expect(content.contains(pagination)).toBe(false);
    expect(comesBefore(content, pagination)).toBe(true);

    const fourRows = Array.from({ length: 4 }, (_, index) => ({
      name: `Mill ${String(index + 1)}`,
      status: "ACTIVE",
      createdAt: "2026-08-19T12:00:00.000Z",
      amount: 10 + index,
    }));
    rerender(<ExampleTable fillsViewport rows={fourRows} />);
    expect(classesOf(root)).toContain("min-h-96");
  });

  it("keeps page scrolling on phones under fillsViewport, where rows are cards", () => {
    stubViewport({ phone: true });
    const { container } = render(<ExampleTable fillsViewport />);

    expect(container.querySelector("[data-fills-viewport]")).toBeNull();
    expect(findSlot(container, "table-container")).toBeNull();
  });

  it("holds the same frame while loading", () => {
    const { container, rerender } = render(<DataTableSkeleton columnCount={4} rowCount={2} fillsViewport />);

    const skeleton = getSlot(container, "data-table-skeleton");
    expect(skeleton.hasAttribute("data-fills-viewport")).toBe(true);
    expect(classesOf(skeleton)).toEqual(expect.arrayContaining(["min-h-60", "flex-1"]));
    expect(classesOf(getSlot(container, "table-container"))).toEqual(
      expect.arrayContaining(["min-h-0", "overflow-auto"]),
    );
    expect(findSlot(container, "data-table-skeleton-pagination")).not.toBeNull();

    rerender(<DataTableSkeleton columnCount={4} rowCount={2} />);
    expect(container.querySelector("[data-fills-viewport]")).toBeNull();
    expect(classesOf(getSlot(container, "table-container"))).toContain("overflow-x-auto");
  });
});

describe("DataTable content header", () => {
  it("leaves the frame holding only the table when none is given", () => {
    const { container } = render(<ExampleTable />);

    const frame = getSlot(container, "data-table-content");
    expect(frame.childElementCount).toBe(1);
    expect(frame.firstElementChild?.getAttribute("data-slot")).toBe("data-table-scroll-area");
    expect(frame.querySelector('[data-slot="table-frame"] table')).not.toBeNull();
  });

  it("sits inside the frame, before the table, on wide screens and is dropped on phones", () => {
    const band = <div data-testid="band">Band</div>;
    const { container, unmount } = render(<ExampleTable contentHeader={band} />);

    const frame = getSlot(container, "data-table-content");
    expect(frame.childElementCount).toBe(2);
    expect(frame.firstElementChild).toBe(screen.getByTestId("band"));
    expect(frame.lastElementChild?.getAttribute("data-slot")).toBe("data-table-scroll-area");
    unmount();

    stubViewport({ phone: true });
    render(<ExampleTable contentHeader={band} />);
    expect(screen.queryByTestId("band")).toBeNull();
  });
});

function SearchableTable({
  onCommit = () => undefined,
  contentHeader,
}: {
  readonly onCommit?: (term: string) => void;
  readonly contentHeader?: React.ReactNode;
}) {
  const { table } = useDataTable({ data: ROWS, columns: COLUMNS, pageCount: 1 });
  return (
    <DataTable table={table} contentHeader={contentHeader}>
      <DataTableToolbar
        table={table}
        search={<DataTableSearchInput aria-label="Search Rows" value="" onCommit={onCommit} />}
      />
    </DataTable>
  );
}

describe("DataTable top bar", () => {
  it("draws the toolbar inside the frame, above the column headers, and keeps the search working", () => {
    const onCommit = vi.fn();
    const { container } = render(<SearchableTable onCommit={onCommit} />);

    const topBar = getSlot(getSlot(container, "data-table-content"), "data-table-top-bar");
    const search = screen.getByRole("textbox", { name: "Search Rows" });
    expect(topBar.contains(search)).toBe(true);
    expect(screen.getByRole("toolbar").hasAttribute("data-attached")).toBe(true);
    expect(comesBefore(topBar, getSlot(container, "table-header"))).toBe(true);

    fireEvent.change(search, { target: { value: "a" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith("a");
  });

  it("comes before a content header", () => {
    const { container } = render(<SearchableTable contentHeader={<div data-testid="band">Band</div>} />);

    expect(getSlot(container, "data-table-top-bar").nextElementSibling).toBe(screen.getByTestId("band"));
  });

  it("stays above the cards on phones, outside the frame", () => {
    stubViewport({ phone: true });
    const { container } = render(<SearchableTable />);

    const toolbar = screen.getByRole("toolbar");
    expect(getSlot(container, "data-table-content").contains(toolbar)).toBe(false);
    expect(findSlot(container, "data-table-top-bar")).toBeNull();
    expect(toolbar.hasAttribute("data-attached")).toBe(false);
  });

  it("is absent when there are no controls and nothing is hidden", () => {
    const { container } = render(<ExampleTable />);

    expect(findSlot(container, "data-table-top-bar")).toBeNull();
    expect(container.textContent).not.toContain("Hidden");
  });
});

function HiddenStatusTable({
  toolbar,
  filterInHeader = false,
  filters = [],
}: {
  readonly toolbar: "none" | "withColumnsMenu" | "withoutColumnsMenu";
  readonly filterInHeader?: boolean;
  readonly filters?: DataTableState["filters"];
}) {
  const [state, setState] = React.useState<DataTableState>({ ...UNFILTERED_STATE, filters });
  const { table } = useDataTable({
    data: ROWS,
    columns: COLUMNS,
    pageCount: 1,
    state,
    onStateChange: setState,
    filterInHeader,
    initialState: { columnVisibility: { status: false } },
  });
  return (
    <DataTable table={table}>
      {toolbar === "none" ? null : <DataTableToolbar table={table} columnsMenu={toolbar === "withColumnsMenu"} />}
    </DataTable>
  );
}

describe("DataTable hidden columns and empty top bar", () => {
  it("shows a note with Show All when the table has no toolbar", () => {
    render(<HiddenStatusTable toolbar="none" />);
    expect(screen.getByText("1 Column Hidden")).toBeDefined();
    expect(screen.queryByRole("columnheader", { name: /Status/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show All" }));

    expect(screen.queryByText("1 Column Hidden")).toBeNull();
    expect(screen.getByRole("columnheader", { name: /Status/ })).toBeDefined();
  });

  it("shows the note when the toolbar turns its column choices off", () => {
    render(<HiddenStatusTable toolbar="withoutColumnsMenu" />);

    expect(screen.getByText("1 Column Hidden")).toBeDefined();
    expect(screen.getByRole("button", { name: "Show All" })).toBeDefined();
  });

  it("counts hidden columns on the Settings button instead of showing the note", () => {
    render(<HiddenStatusTable toolbar="withColumnsMenu" />);

    expect(screen.getByRole("button", { name: "Settings, 1 Hidden" })).toBeDefined();
    expect(screen.queryByText("1 Column Hidden")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show All" })).toBeNull();
  });

  it("hides the band for a toolbar with nothing to draw, and brings it back with a header-filter chip", () => {
    const { container, rerender } = render(<HiddenStatusTable toolbar="withoutColumnsMenu" filterInHeader />);
    expect(getSlot(container, "data-table-top-bar").hasAttribute("data-empty")).toBe(true);

    rerender(
      <HiddenStatusTable
        key="with-chip"
        toolbar="withoutColumnsMenu"
        filterInHeader
        filters={[{ id: "name", value: "North" }]}
      />,
    );
    expect(getSlot(container, "data-table-top-bar").hasAttribute("data-empty")).toBe(false);
    expect(screen.getByRole("button", { name: /Remove/ })).toBeDefined();
  });

  it("keeps the band for a toolbar that draws the Settings menu", () => {
    const { container } = render(<HiddenStatusTable toolbar="withColumnsMenu" filterInHeader />);

    expect(getSlot(container, "data-table-top-bar").hasAttribute("data-empty")).toBe(false);
  });
});
