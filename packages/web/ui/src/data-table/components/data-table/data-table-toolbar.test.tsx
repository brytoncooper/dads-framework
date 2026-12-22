/**
 * What: the toolbar's Columns menu shows by default and only an explicit
 * `columnsMenu={false}` takes it away; a header-filter column that becomes
 * filterable on a later render (its options load late) still gets its applied
 * chip; and a top bar too narrow for its one-line row folds its filter pills
 * into one Filters button instead of wrapping, while the Columns button counts
 * hidden columns and no scroll control or hidden-columns note sits in the bar.
 * Why: a table may offer its column choices elsewhere, such as in a band
 * inside its frame, and every other table must keep its own button. A crowded
 * top bar wrapping onto two or three rows at 1024px is hard to read; one row
 * with Filters is not.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDataTable } from "../../hooks/use-data-table.js";
import { defaultDataTableState } from "../../lib/data-table-search-params.js";
import type { DataTableState } from "../../lib/data-table-search-params.js";
import type { FilterGroup } from "../../lib/filter-groups.js";
import { DataTable } from "./data-table.js";
import { DataTableSearchInput } from "./data-table-search-input.js";
import { DataTableToolbar } from "./data-table-toolbar.js";

type Load = {
  id: string;
  ticket: string;
  carrier: string;
};

const LOADS: Load[] = [{ id: "load-1", ticket: "T-1001", carrier: "Prairie Freight" }];

/** The first column names each row and is never hideable; Carrier is. */
const COLUMNS: ColumnDef<Load>[] = [
  {
    id: "ticket",
    accessorKey: "ticket",
    header: "Ticket",
    meta: { label: "Ticket" },
  },
  {
    id: "carrier",
    accessorKey: "carrier",
    header: "Carrier",
    meta: { label: "Carrier" },
  },
];

function LoadsTable({ columnsMenu = true }: { readonly columnsMenu?: boolean }) {
  const { table } = useDataTable({
    data: LOADS,
    columns: COLUMNS,
    pageCount: 1,
  });
  return (
    <DataTable table={table}>
      <DataTableToolbar table={table} columnsMenu={columnsMenu} />
    </DataTable>
  );
}

/** The table measures its scroll edges in browsers; jsdom has no observer. */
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

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("DataTableToolbar Settings menu opt-out", () => {
  it("draws the Settings button by default when a column can be hidden", () => {
    render(<LoadsTable />);

    expect(screen.getByRole("button", { name: "Settings" })).toBeDefined();
  });

  it("draws the Settings button when columnsMenu is true", () => {
    render(<LoadsTable columnsMenu />);

    expect(screen.getByRole("button", { name: "Settings" })).toBeDefined();
  });

  it("leaves the Settings button out when columnsMenu is false", () => {
    render(<LoadsTable columnsMenu={false} />);

    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("toolbar")).toBeDefined();
  });
});

const CARRIER_FILTER_STATE: DataTableState = {
  ...defaultDataTableState,
  filters: [{ id: "carrier", value: ["Prairie Freight"] }],
};

const PLAIN_CARRIER: ColumnDef<Load> = {
  id: "carrier",
  accessorKey: "carrier",
  header: "Carrier",
  meta: { label: "Carrier" },
};

const FILTERABLE_CARRIER: ColumnDef<Load> = {
  ...PLAIN_CARRIER,
  enableColumnFilter: true,
  meta: {
    label: "Carrier",
    variant: "select",
    options: [{ value: "Prairie Freight", label: "Prairie Freight Co." }],
  },
};

function HeaderFilterTable({
  carrier,
  onStateChange = () => undefined,
  onClearAllFilters,
  clearAllHandlesHeaderFilters = false,
  filterGroups = [],
}: {
  readonly carrier: ColumnDef<Load>;
  readonly filterGroups?: readonly FilterGroup[];
  readonly onStateChange?: (next: DataTableState) => void;
  readonly onClearAllFilters?: () => void;
  readonly clearAllHandlesHeaderFilters?: boolean;
}) {
  const columns = React.useMemo(() => [COLUMNS[0] ?? PLAIN_CARRIER, carrier], [carrier]);
  const { table } = useDataTable({
    data: LOADS,
    columns,
    pageCount: 1,
    filterInHeader: true,
    state: CARRIER_FILTER_STATE,
    onStateChange,
  });
  return (
    <DataTable table={table}>
      <DataTableToolbar
        table={table}
        filterGroups={filterGroups}
        clearAllHandlesHeaderFilters={clearAllHandlesHeaderFilters}
        {...(onClearAllFilters === undefined ? {} : { onClearAllFilters })}
      />
    </DataTable>
  );
}

const CARRIER_CHIP = { name: "Remove Carrier: Prairie Freight Co." };

describe("DataTableToolbar applied header-filter chips", () => {
  it("shows the chip for a filterable column present from the first render", () => {
    render(<HeaderFilterTable carrier={FILTERABLE_CARRIER} />);

    expect(screen.getByRole("button", CARRIER_CHIP)).toBeDefined();
  });

  it("shows the chip once a column's filter metadata arrives on a later render", () => {
    const rendered = render(<HeaderFilterTable carrier={PLAIN_CARRIER} />);
    expect(screen.queryByRole("button", CARRIER_CHIP)).toBeNull();

    rendered.rerender(<HeaderFilterTable carrier={FILTERABLE_CARRIER} />);

    expect(screen.getByRole("button", CARRIER_CHIP)).toBeDefined();
  });
});

describe("DataTableToolbar Clear All", () => {
  const CLEAR_ALL = { name: "Clear All" };

  it("clears the column filters when the page supplies no handler", () => {
    const onStateChange = vi.fn();
    render(<HeaderFilterTable carrier={FILTERABLE_CARRIER} onStateChange={onStateChange} />);

    fireEvent.click(screen.getByRole("button", CLEAR_ALL));

    expect(onStateChange).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({ filters: [] }));
  });

  it("clears the page's own groups along with the column filters when there is no handler", () => {
    const onStateChange = vi.fn();
    const onSelectedChange = vi.fn();
    render(
      <HeaderFilterTable
        carrier={FILTERABLE_CARRIER}
        onStateChange={onStateChange}
        filterGroups={[
          {
            id: "type",
            label: "Type",
            options: [{ value: "SALE", label: "Sales" }],
            selected: ["SALE"],
            onSelectedChange,
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", CLEAR_ALL));

    expect(onSelectedChange).toHaveBeenCalledExactlyOnceWith([]);
    expect(onStateChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filters: [] }));
  });

  it("runs only the page's handler when it also clears the header filters, so the URL is written once", () => {
    const onStateChange = vi.fn();
    const onClearAllFilters = vi.fn();
    render(
      <HeaderFilterTable
        carrier={FILTERABLE_CARRIER}
        onStateChange={onStateChange}
        onClearAllFilters={onClearAllFilters}
        clearAllHandlesHeaderFilters
      />,
    );

    fireEvent.click(screen.getByRole("button", CLEAR_ALL));

    expect(onClearAllFilters).toHaveBeenCalledTimes(1);
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it("still clears the column filters after a handler that does not clear them", () => {
    const onStateChange = vi.fn();
    const onClearAllFilters = vi.fn();
    render(
      <HeaderFilterTable
        carrier={FILTERABLE_CARRIER}
        onStateChange={onStateChange}
        onClearAllFilters={onClearAllFilters}
      />,
    );

    fireEvent.click(screen.getByRole("button", CLEAR_ALL));

    expect(onClearAllFilters).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenCalledTimes(1);
  });
});

function StandaloneToolbar() {
  const { table } = useDataTable({
    data: LOADS,
    columns: COLUMNS,
    pageCount: 1,
  });
  return <DataTableToolbar table={table} />;
}

describe("DataTableToolbar top bar attachment", () => {
  it("marks itself attached and drops its own padding inside a DataTable", () => {
    render(<LoadsTable />);

    const toolbar = screen.getByRole("toolbar");
    expect(toolbar.hasAttribute("data-attached")).toBe(true);
    expect(toolbar.className).not.toContain("p-1");
    expect(toolbar.querySelector('[data-slot="data-table-toolbar-row"]')?.className).toContain("gap-1.5");
    expect(toolbar.querySelector('[data-slot="data-table-toolbar-columns"]')?.className).toContain("self-center");
  });

  it("keeps its own padding and spacing when rendered outside a DataTable", () => {
    render(<StandaloneToolbar />);

    const toolbar = screen.getByRole("toolbar");
    expect(toolbar.hasAttribute("data-attached")).toBe(false);
    expect(toolbar.className).toContain("p-1");
    expect(toolbar.querySelector('[data-slot="data-table-toolbar-row"]')?.className).toContain("gap-2");
    expect(toolbar.querySelector('[data-slot="data-table-toolbar-columns"]')?.className).toContain("self-start");
  });
});

/** A ResizeObserver that lets a test say "the bar just resized". */
class ResizeTrigger {
  static readonly instances: ResizeTrigger[] = [];
  readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ResizeTrigger.instances.push(this);
  }
  observe(): undefined {
    return undefined;
  }
  unobserve(): undefined {
    return undefined;
  }
  disconnect(): undefined {
    return undefined;
  }
  static resizeAll(): void {
    for (const instance of ResizeTrigger.instances) {
      instance.callback([], instance);
    }
  }
}

/**
 * jsdom has no layout, so every width reads 0. This reports the toolbar row's
 * own width and the width its one-line layout needs; every other element
 * still reads 0.
 */
function reportToolbarRowWidths(widths: { available: number; readonly needed: number }): () => void {
  const isToolbarRow = (element: HTMLElement) => element.dataset["slot"] === "data-table-toolbar-row";
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isToolbarRow(this) ? widths.available : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isToolbarRow(this) ? widths.needed : 0;
    },
  });
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    Reflect.deleteProperty(HTMLElement.prototype, "scrollWidth");
  };
}

function FilteredLoadsTable() {
  const [type, setType] = React.useState<readonly string[]>([]);
  const { table } = useDataTable({
    data: LOADS,
    columns: COLUMNS,
    pageCount: 1,
    initialState: { columnVisibility: { carrier: false } },
  });
  return (
    <DataTable table={table}>
      <DataTableToolbar
        table={table}
        search={<DataTableSearchInput aria-label="Search Loads" value="" onCommit={() => undefined} />}
        filterGroups={[
          {
            id: "type",
            label: "Type",
            options: [
              { value: "SALE", label: "Sales" },
              { value: "TRANSFER", label: "Transfers" },
            ],
            selected: type,
            onSelectedChange: setType,
          },
        ]}
      />
    </DataTable>
  );
}

function toolbarRow(): HTMLElement {
  const row = screen
    .getByRole("toolbar", { hidden: true })
    .querySelector<HTMLElement>('[data-slot="data-table-toolbar-row"]');
  if (!row) throw new Error("Expected the toolbar row.");
  return row;
}

describe("DataTableToolbar narrow top bar", () => {
  let restoreWidths: () => void = () => undefined;

  beforeEach(() => {
    ResizeTrigger.instances.length = 0;
    vi.stubGlobal("ResizeObserver", ResizeTrigger);
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    restoreWidths();
    restoreWidths = () => undefined;
  });

  it("keeps the filter pills on the row when the row fits", () => {
    restoreWidths = reportToolbarRowWidths({ available: 1000, needed: 600 });
    render(<FilteredLoadsTable />);

    expect(toolbarRow().hasAttribute("data-collapsed")).toBe(false);
    expect(within(toolbarRow()).getByRole("button", { name: "Type" })).toBeDefined();
    expect(within(toolbarRow()).queryByRole("button", { name: /^Filters/ })).toBeNull();
  });

  it("folds the filter pills into one Filters button when the row would not fit, never wrapping", () => {
    restoreWidths = reportToolbarRowWidths({ available: 500, needed: 720 });
    render(<FilteredLoadsTable />);

    const row = toolbarRow();
    expect(row.hasAttribute("data-collapsed")).toBe(true);
    expect(row.className).toContain("flex-nowrap");
    expect(row.className).not.toContain("flex-wrap");
    expect(within(row).getByRole("textbox", { name: "Search Loads" })).toBeDefined();
    expect(within(row).queryByRole("button", { name: "Type" })).toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Filters" }));
    const sheet = screen.getByRole("dialog", { name: "Filters" });
    expect(sheet.getAttribute("data-side")).toBe("right");
    fireEvent.click(within(sheet).getByRole("button", { name: "Sales" }));

    // The open sheet hides the page from assistive tech, so look past that.
    expect(
      within(toolbarRow()).getByRole("button", {
        name: "Filters, 1 Applied",
        hidden: true,
      }),
    ).toBeDefined();
  });

  it("opens back out only once the row is comfortably wider than the one-line layout needs", () => {
    const widths = { available: 500, needed: 720 };
    restoreWidths = reportToolbarRowWidths(widths);
    render(<FilteredLoadsTable />);
    expect(toolbarRow().hasAttribute("data-collapsed")).toBe(true);

    widths.available = 730;
    act(() => {
      ResizeTrigger.resizeAll();
    });
    expect(toolbarRow().hasAttribute("data-collapsed")).toBe(true);

    widths.available = 760;
    act(() => {
      ResizeTrigger.resizeAll();
    });
    expect(toolbarRow().hasAttribute("data-collapsed")).toBe(false);
    expect(within(toolbarRow()).getByRole("button", { name: "Type" })).toBeDefined();
  });

  it("counts hidden columns on the Settings button and offers Reset Layout in its menu", () => {
    render(<FilteredLoadsTable />);

    const settings = within(toolbarRow()).getByRole("button", {
      name: "Settings, 1 Hidden",
    });
    expect(settings.textContent).toContain("1 Hidden");
    expect(screen.queryByText(/Column Hidden/)).toBeNull();

    fireEvent.keyDown(settings, { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset Layout" }));

    expect(within(toolbarRow()).getByRole("button", { name: "Settings" })).toBeDefined();
  });

  it("puts no scroll control or hidden-columns note in the top bar", () => {
    const { container } = render(<FilteredLoadsTable />);

    const topBar = container.querySelector<HTMLElement>('[data-slot="data-table-top-bar"]');
    if (!topBar) throw new Error("Expected the table's top bar.");
    expect(within(topBar).queryByRole("button", { name: /Scroll/ })).toBeNull();
    expect(topBar.textContent).not.toContain("Scroll");
    expect(within(topBar).queryByRole("button", { name: "Show All" })).toBeNull();
  });
});
