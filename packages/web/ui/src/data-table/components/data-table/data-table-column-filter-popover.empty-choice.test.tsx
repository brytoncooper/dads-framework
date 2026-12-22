/**
 * What: a multi-select header filter offers a first, separate "has none"
 * choice only when its column opts in with `meta.emptyChoice`. Picking it
 * alone filters on `isEmpty` (`area.isEmpty.` in the URL); it and the values
 * are exclusive, each clearing the other, and the popover says so. The
 * applied chip names it ("Area: Unassigned"), and it survives a reload and
 * back/forward through the real URL codecs. Columns that do not opt in look
 * and behave exactly as before.
 * Why: lists need "show me the unassigned ones", but the filter grammar has
 * one operator per column, so "none OR one of these" cannot be one clause —
 * a mixed pick would silently lose a side. Showing the choice on columns that
 * can never be empty would offer a filter that always returns nothing.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { useDataTable } from "../../hooks/use-data-table.js";
import { dataTableSearchSchema, toDataTableSearchParams } from "../../lib/data-table-search-params.js";
import type { EmptyChoice } from "../../lib/data-table-types.js";
import { DataTable } from "./data-table.js";
import { DataTableColumnHeader } from "./data-table-column-header.js";
import { DataTableToolbar } from "./data-table-toolbar.js";

type Stockpile = { id: string; name: string; area: string | null };

const STOCKPILES: Stockpile[] = [
  { id: "1", name: "Base Rock", area: "PIT_1" },
  { id: "2", name: "Pea Gravel", area: null },
];

const UNASSIGNED: EmptyChoice = { label: "Unassigned" };
const HELPER_LINE = "Unassigned can't be combined with other choices.";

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

/** Every media query answers `matches`, so `true` is a phone-width screen. */
function stubMatchMedia(matches: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  stubMatchMedia(false);
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

function useStockpileColumns(emptyChoice: EmptyChoice | undefined): ColumnDef<Stockpile>[] {
  return React.useMemo<ColumnDef<Stockpile>[]>(
    () => [
      { id: "name", accessorKey: "name", header: "Name" },
      {
        id: "area",
        accessorKey: "area",
        enableColumnFilter: true,
        meta: {
          label: "Area",
          variant: "multiSelect",
          options: [
            { label: "Pit 1", value: "PIT_1" },
            { label: "Pit 2", value: "PIT_2" },
          ],
          ...(emptyChoice === undefined ? {} : { emptyChoice }),
        },
        header: ({ column }) => <DataTableColumnHeader column={column} label="Area" />,
      },
    ],
    [emptyChoice],
  );
}

/**
 * The table as a route drives it: the `filters` search param is the only
 * state, read through `dataTableSearchSchema` and written back through
 * `toDataTableSearchParams`, exactly as the router middleware does.
 */
function StockpilesTable({
  url,
  onUrlChange,
  emptyChoice,
}: {
  readonly url: string | undefined;
  readonly onUrlChange: (url: string | undefined) => void;
  readonly emptyChoice?: EmptyChoice;
}) {
  const columns = useStockpileColumns(emptyChoice);
  const state = React.useMemo(() => dataTableSearchSchema.parse({ filters: url }), [url]);
  const { table } = useDataTable({
    data: STOCKPILES,
    columns,
    pageCount: 1,
    state,
    filterInHeader: true,
    onStateChange: (next) => {
      onUrlChange(toDataTableSearchParams(next).filters);
    },
  });
  return (
    <DataTable table={table}>
      <DataTableToolbar table={table} />
    </DataTable>
  );
}

/** A page that keeps its URL in local state and reports every write. */
function StockpilesPage({
  initialUrl,
  onUrlChange,
  emptyChoice,
}: {
  readonly initialUrl?: string;
  readonly onUrlChange?: (url: string | undefined) => void;
  readonly emptyChoice?: EmptyChoice;
}) {
  const [url, setUrl] = React.useState(initialUrl);
  return (
    <StockpilesTable
      url={url}
      {...(emptyChoice === undefined ? {} : { emptyChoice })}
      onUrlChange={(next) => {
        setUrl(next);
        onUrlChange?.(next);
      }}
    />
  );
}

function openAreaFilter(): void {
  fireEvent.click(screen.getByRole("button", { name: "Area filter value" }));
}

function pick(name: string): void {
  fireEvent.click(screen.getByRole("option", { name }));
}

function checkboxState(name: string): string | null | undefined {
  return screen
    .getByRole("option", { name })
    .querySelector('[data-slot="data-table-filter-checkbox"]')
    ?.getAttribute("data-state");
}

function appliedChipTexts(): string[] {
  return [...document.querySelectorAll('[data-slot="applied-filter-chip"]')].map((chip) => chip.textContent);
}

describe("multi-select empty choice", () => {
  it("is absent, and values toggle as before, when the column does not opt in", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage onUrlChange={onUrlChange} />);
    openAreaFilter();

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Pit 1", "Pit 2"]);
    expect(screen.queryByText(HELPER_LINE)).toBeNull();

    pick("Pit 1");
    pick("Pit 2");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.PIT_1,PIT_2");
    expect(appliedChipTexts()).toEqual(["Area: Pit 1", "Area: Pit 2"]);
  });

  it("shows the opted-in choice first, with its helper line", () => {
    render(<StockpilesPage emptyChoice={UNASSIGNED} />);
    openAreaFilter();

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Unassigned", "Pit 1", "Pit 2"]);
    expect(checkboxState("Unassigned")).toBe("unchecked");
    expect(screen.getByText(HELPER_LINE)).toBeDefined();
  });

  it("filters on isEmpty when picked alone, and names it on the chip", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    openAreaFilter();

    pick("Unassigned");

    expect(onUrlChange).toHaveBeenLastCalledWith("area.isEmpty.");
    expect(dataTableSearchSchema.parse({ filters: "area.isEmpty." }).filters).toEqual([
      { id: "area", operator: "isEmpty", value: "" },
    ]);
    expect(checkboxState("Unassigned")).toBe("checked");
    expect(appliedChipTexts()).toEqual(["Area: Unassigned"]);
  });

  it("clears the values when the empty choice is picked, and the empty choice when a value is", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    openAreaFilter();

    pick("Pit 1");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.PIT_1");

    pick("Unassigned");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.isEmpty.");
    expect(checkboxState("Pit 1")).toBe("unchecked");
    expect(checkboxState("Unassigned")).toBe("checked");

    pick("Pit 2");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.PIT_2");
    expect(checkboxState("Unassigned")).toBe("unchecked");
    expect(checkboxState("Pit 2")).toBe("checked");
    expect(appliedChipTexts()).toEqual(["Area: Pit 2"]);
  });

  it("clears the filter when the empty choice is unpicked or its chip removed", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    openAreaFilter();

    pick("Unassigned");
    pick("Unassigned");
    expect(onUrlChange).toHaveBeenLastCalledWith(undefined);

    pick("Unassigned");
    const chip = document.querySelector('[data-slot="applied-filter-chip"]');
    const removeButton = chip?.querySelector("button");
    if (!(removeButton instanceof HTMLElement)) {
      throw new Error("expected the Unassigned chip's remove button");
    }
    fireEvent.click(removeButton);
    expect(onUrlChange).toHaveBeenLastCalledWith(undefined);
  });

  it("comes back checked after a reload of the URL it wrote", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    openAreaFilter();
    pick("Unassigned");
    const written: unknown = onUrlChange.mock.lastCall?.[0];
    if (typeof written !== "string") throw new Error("expected a URL write");
    cleanup();

    render(<StockpilesPage emptyChoice={UNASSIGNED} initialUrl={written} />);
    expect(appliedChipTexts()).toEqual(["Area: Unassigned"]);
    openAreaFilter();
    expect(checkboxState("Unassigned")).toBe("checked");
  });

  it("follows back and forward between the empty choice and values", () => {
    const onUrlChange = (): undefined => undefined;
    const { rerender } = render(
      <StockpilesTable url="area.isEmpty." emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />,
    );
    expect(appliedChipTexts()).toEqual(["Area: Unassigned"]);

    rerender(<StockpilesTable url="area.PIT_1" emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    expect(appliedChipTexts()).toEqual(["Area: Pit 1"]);

    rerender(<StockpilesTable url="area.isEmpty." emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    expect(appliedChipTexts()).toEqual(["Area: Unassigned"]);
    openAreaFilter();
    expect(checkboxState("Unassigned")).toBe("checked");
    expect(checkboxState("Pit 1")).toBe("unchecked");
  });
});

/**
 * What: a phone-width `filterInHeader` table has no column headers, so its
 * column filters live in the toolbar's Filters sheet. A multi-select column
 * that opts in offers the same empty choice there: first, in its own group,
 * with the helper line; picking it sends `<field>.isEmpty.`; an `isEmpty`
 * filter from the URL shows it checked with the right count.
 * Why: without it a phone reader could not pick "Unassigned", and a shared
 * `area.isEmpty.` link showed one selection with nothing checked.
 */
describe("multi-select empty choice in the phone Filters sheet", () => {
  beforeEach(() => {
    stubMatchMedia(true);
  });
  afterEach(() => {
    stubMatchMedia(false);
  });

  function openAreaFilterInSheet(): void {
    fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Area/ }));
  }

  function isChecked(name: string): boolean {
    return (
      screen
        .getByRole("option", { name })
        .querySelector('[data-slot="data-table-multi-select-checkbox"]')
        ?.classList.contains("bg-primary") ?? false
    );
  }

  function areaTriggerCount(): string | null | undefined {
    return screen.getByRole("button", { name: /^Area/ }).querySelector(".lg\\:hidden")?.textContent;
  }

  it("lists values only, and toggles them as before, when the column does not opt in", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage onUrlChange={onUrlChange} />);
    openAreaFilterInSheet();

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Pit 1", "Pit 2"]);
    expect(screen.queryByText(HELPER_LINE)).toBeNull();

    pick("Pit 1");
    pick("Pit 2");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.PIT_1,PIT_2");
  });

  it("shows the opted-in choice first, with its helper line", () => {
    render(<StockpilesPage emptyChoice={UNASSIGNED} />);
    openAreaFilterInSheet();

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Unassigned", "Pit 1", "Pit 2"]);
    expect(isChecked("Unassigned")).toBe(false);
    expect(screen.getByText(HELPER_LINE)).toBeDefined();
  });

  it("filters on isEmpty when picked, and swaps with values as the popover does", () => {
    const onUrlChange = vi.fn();
    render(<StockpilesPage emptyChoice={UNASSIGNED} onUrlChange={onUrlChange} />);
    openAreaFilterInSheet();

    pick("Pit 1");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.PIT_1");

    pick("Unassigned");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.isEmpty.");
    expect(isChecked("Unassigned")).toBe(true);
    expect(isChecked("Pit 1")).toBe(false);

    pick("Pit 2");
    expect(onUrlChange).toHaveBeenLastCalledWith("area.PIT_2");
    expect(isChecked("Unassigned")).toBe(false);

    pick("Pit 2");
    pick("Unassigned");
    pick("Unassigned");
    expect(onUrlChange).toHaveBeenLastCalledWith(undefined);
  });

  it("shows an isEmpty filter from the URL as checked, counted once", () => {
    render(<StockpilesPage emptyChoice={UNASSIGNED} initialUrl="area.isEmpty." />);
    openAreaFilterInSheet();

    expect(areaTriggerCount()).toBe("1");
    expect(isChecked("Unassigned")).toBe(true);
    expect(isChecked("Pit 1")).toBe(false);
    expect(screen.getByRole("button", { name: /^Area/ }).textContent).toContain("Unassigned");
  });
});
