// @vitest-environment jsdom
/** Server-selected page sizes remain visible even when absent from the suggested picker choices. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DataTableConfigProvider } from "../../config/data-table-config-provider.js";
import { useDataTable } from "../../hooks/use-data-table.js";
import {
  createDataTableSearch,
  type DataTableState,
  defaultDataTableState,
} from "../../lib/data-table-search-params.js";
import { DataTablePagination } from "./data-table-pagination.js";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("DataTablePagination current page size", () => {
  it.each([25, 75, 20])(
    "displays the actual %i rows per page without altering the selected server query",
    (perPage) => {
      render(<Pagination perPage={perPage} />);
      expect(screen.getByRole("combobox", { name: "Rows per Page" }).textContent).toBe(String(perPage));
    },
  );

  it("opens on 25 rows per page when the URL names no page size", () => {
    render(<Pagination />);
    expect(screen.getByRole("combobox", { name: "Rows per Page" }).textContent).toBe("25");
  });

  it("opens on the host's page size when its search schema names one", () => {
    const { defaultState } = createDataTableSearch({ defaultPageSize: 50 });
    render(<Pagination initial={defaultState} />);
    expect(screen.getByRole("combobox", { name: "Rows per Page" }).textContent).toBe("50");
  });

  it("offers the common sizes plus the host's default and the size in use", () => {
    render(
      <DataTableConfigProvider defaultPageSize={40}>
        <Pagination perPage={75} />
      </DataTableConfigProvider>,
    );
    expect(offeredPageSizes()).toEqual(["10", "25", "40", "50", "75", "100"]);
  });

  it("offers only the caller's sizes when it names them", () => {
    render(<Pagination perPage={20} pageSizeOptions={[20, 60]} />);
    expect(offeredPageSizes()).toEqual(["20", "60"]);
  });
});

/**
 * What: the page picker jumps straight to a typed page, within 1..pageCount.
 * Why: readers should not step through intermediate pages to reach one.
 */
describe("DataTablePagination page picker", () => {
  it("shows the current page and the page count", () => {
    render(<Pagination page={2} pageCount={12} />);

    expect(pageField().value).toBe("2");
    expect(screen.getByText("of 12")).toBeDefined();
  });

  it("jumps to the typed page on Enter and keeps sort and filters", () => {
    const filters = [{ id: "id", value: "recipe" }];
    const states: DataTableState[] = [];
    render(
      <Pagination
        pageCount={12}
        initial={{
          ...defaultDataTableState,
          sort: [{ id: "id", desc: true }],
          filters,
        }}
        onChange={(next) => states.push(next)}
      />,
    );

    typePage("7");
    fireEvent.keyDown(pageField(), { key: "Enter" });

    expect(pageField().value).toBe("7");
    expect(states.at(-1)).toMatchObject({
      page: 7,
      sort: [{ id: "id", desc: true }],
      filters,
    });
  });

  it("jumps to the typed page when the field loses focus", () => {
    render(<Pagination pageCount={12} />);

    typePage("4");
    fireEvent.blur(pageField());

    expect(pageField().value).toBe("4");
  });

  it("moves to the last page when the typed page is past the end", () => {
    render(<Pagination pageCount={12} />);

    typePage("99");
    fireEvent.keyDown(pageField(), { key: "Enter" });

    expect(pageField().value).toBe("12");
  });

  it("moves to the first page when the typed page is below one", () => {
    render(<Pagination page={5} pageCount={12} />);

    typePage("0");
    fireEvent.keyDown(pageField(), { key: "Enter" });

    expect(pageField().value).toBe("1");
  });

  it.each(["", "2.5", "-3"])("puts the current page back when %j is not a page number", (typed) => {
    const states: DataTableState[] = [];
    render(<Pagination page={3} pageCount={12} onChange={(next) => states.push(next)} />);

    typePage(typed);
    fireEvent.blur(pageField());

    expect(pageField().value).toBe("3");
    expect(states).toEqual([]);
  });

  it("does not ask for the page it is already on", () => {
    const states: DataTableState[] = [];
    render(<Pagination page={3} pageCount={12} onChange={(next) => states.push(next)} />);

    typePage("3");
    fireEvent.blur(pageField());

    expect(states).toEqual([]);
  });

  it("follows the next-page button", () => {
    render(<Pagination pageCount={12} />);

    fireEvent.click(screen.getByRole("button", { name: "Go to Next Page" }));

    expect(pageField().value).toBe("2");
  });

  it("stays accurate when the page count changes", () => {
    const { rerender } = render(<Pagination page={2} pageCount={12} />);

    rerender(<Pagination page={2} pageCount={3} />);

    expect(screen.getByText("of 3")).toBeDefined();
    expect(pageField().max).toBe("3");
  });

  it("drops an unfinished edit when the page changes elsewhere", () => {
    render(<Pagination pageCount={12} />);

    typePage("9");
    fireEvent.click(screen.getByRole("button", { name: "Go to Next Page" }));

    expect(pageField().value).toBe("2");
  });

  it("lets a stale page past the end be typed back to the last page", () => {
    const states: DataTableState[] = [];
    render(<Pagination page={99} pageCount={12} onChange={(next) => states.push(next)} />);

    expect(pageField().disabled).toBe(false);
    expect(pageField().value).toBe("99");

    typePage("12");
    fireEvent.keyDown(pageField(), { key: "Enter" });

    expect(states.at(-1)).toMatchObject({ page: 12 });
    expect(pageField().value).toBe("12");
  });

  it("keeps the picker usable when deleting rows leaves a stale page past a single page", () => {
    const states: DataTableState[] = [];
    render(<Pagination page={2} pageCount={1} onChange={(next) => states.push(next)} />);

    expect(pageField().disabled).toBe(false);

    typePage("1");
    fireEvent.keyDown(pageField(), { key: "Enter" });

    expect(states.at(-1)).toMatchObject({ page: 1 });
    expect(pageField().value).toBe("1");
    expect(pageField().disabled).toBe(true);
  });

  it("keeps focus on the page field when a paging button is pressed", () => {
    render(<Pagination pageCount={12} />);

    const notPrevented = fireEvent.mouseDown(screen.getByRole("button", { name: "Go to Next Page" }));

    expect(notPrevented).toBe(false);
  });

  it("drops an unfinished edit instead of jumping when focus moves into the Rows per Page menu", () => {
    const states: DataTableState[] = [];
    render(<Pagination page={3} pageCount={12} onChange={(next) => states.push(next)} />);
    const menu = document.createElement("div");
    menu.setAttribute("role", "listbox");
    const option = document.createElement("div");
    option.setAttribute("role", "option");
    option.tabIndex = -1;
    menu.append(option);
    document.body.append(menu);

    typePage("9");
    fireEvent.blur(pageField(), { relatedTarget: option });
    menu.remove();

    expect(states).toEqual([]);
    expect(pageField().value).toBe("3");
  });

  it("does not bring back a drafted page after leaving and returning", () => {
    render(<Pagination pageCount={12} />);

    typePage("9");
    fireEvent.click(screen.getByRole("button", { name: "Go to Next Page" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to Previous Page" }));

    expect(pageField().value).toBe("1");
  });

  it("keeps Enter from submitting an enclosing form", () => {
    render(<Pagination pageCount={12} />);

    typePage("4");
    const notPrevented = fireEvent.keyDown(pageField(), { key: "Enter" });

    expect(notPrevented).toBe(false);
  });

  it("puts the current page back on Escape without jumping", () => {
    const states: DataTableState[] = [];
    render(<Pagination page={3} pageCount={12} onChange={(next) => states.push(next)} />);

    typePage("8");
    const notPrevented = fireEvent.keyDown(pageField(), { key: "Escape" });
    fireEvent.blur(pageField());

    expect(notPrevented).toBe(false);
    expect(pageField().value).toBe("3");
    expect(states).toEqual([]);
  });

  it("has nothing to pick when there is a single page", () => {
    render(<Pagination pageCount={1} />);

    expect(pageField().disabled).toBe(true);
    expect(pageField().value).toBe("1");
  });
});

function offeredPageSizes(): (string | null)[] {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Rows per Page" }), { key: "Enter" });
  return screen.getAllByRole("option").map((option) => option.textContent);
}

function pageField() {
  return screen.getByRole<HTMLInputElement>("spinbutton", { name: "Page" });
}

function typePage(value: string) {
  fireEvent.change(pageField(), { target: { value } });
}

function Pagination({
  perPage,
  page = 1,
  pageCount = 3,
  initial = defaultDataTableState,
  pageSizeOptions,
  onChange,
}: {
  readonly pageSizeOptions?: readonly number[];
  readonly perPage?: number;
  readonly page?: number;
  readonly pageCount?: number;
  readonly initial?: DataTableState;
  readonly onChange?: (next: DataTableState) => void;
}) {
  const [state, setState] = useState<DataTableState>({
    ...initial,
    page,
    perPage: perPage ?? initial.perPage,
  });
  const { table } = useDataTable({
    data: [{ id: "recipe" }],
    columns: [{ accessorKey: "id" }],
    pageCount,
    state,
    onStateChange: (next) => {
      setState(next);
      onChange?.(next);
    },
  });
  return <DataTablePagination table={table} {...(pageSizeOptions === undefined ? {} : { pageSizeOptions })} />;
}
