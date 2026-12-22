/**
 * What: two views that share one `tableId` but show different columns each
 * remember their own column widths and visibility without erasing the
 * other's.
 * Why: resizing, resetting, or hiding a column in one view used to rewrite the
 * stored layout with only that view's columns, wiping what the reader had set
 * for columns that exist only in the other view.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { type ColumnLayoutPart, columnLayoutStorageKey } from "../lib/column-layout-storage.js";
import { useReaderColumnLayout } from "./use-reader-column-layout.js";

type Row = Record<string, string>;

const TABLE_ID = "shipments.list";
const STORAGE_KEY_PREFIX = "acme.data-table";
const SIZING_KEY = storageKeyOf("column-sizing");
const VISIBILITY_KEY = storageKeyOf("column-visibility");
const PINNING_KEY = storageKeyOf("column-pinning");

const TRUCK_COLUMNS: ColumnDef<Row>[] = [{ accessorKey: "name" }, { accessorKey: "plate" }, { accessorKey: "driver" }];
const RAIL_COLUMNS: ColumnDef<Row>[] = [{ accessorKey: "name" }, { accessorKey: "railcar" }, { accessorKey: "driver" }];

function storageKeyOf(part: ColumnLayoutPart): string {
  return columnLayoutStorageKey(STORAGE_KEY_PREFIX, TABLE_ID, part);
}

function mountLayout(columns: ColumnDef<Row>[]) {
  return renderHook(() =>
    useReaderColumnLayout({
      callerColumns: columns,
      initialVisibility: undefined,
      tableId: TABLE_ID,
      storageKeyPrefix: STORAGE_KEY_PREFIX,
    }),
  );
}

function readStoredJson(key: string): unknown {
  return JSON.parse(window.localStorage.getItem(key) ?? "null");
}

afterEach(() => {
  window.localStorage.clear();
});

describe("column widths shared by views with different columns", () => {
  it("keeps the other view's widths when this view resizes", () => {
    const rail = mountLayout(RAIL_COLUMNS);
    act(() => {
      rail.result.current.onColumnSizingChange({ railcar: 310, driver: 140 });
    });
    rail.unmount();

    const truck = mountLayout(TRUCK_COLUMNS);
    act(() => {
      truck.result.current.onColumnSizingChange({ plate: 220, driver: 180 });
    });

    expect(readStoredJson(SIZING_KEY)).toEqual({
      railcar: 310,
      plate: 220,
      driver: 180,
    });
  });

  it("keeps the other view's widths when this view resets its widths", () => {
    window.localStorage.setItem(SIZING_KEY, JSON.stringify({ railcar: 310, plate: 220, driver: 180 }));

    const truck = mountLayout(TRUCK_COLUMNS);
    act(() => {
      truck.result.current.onColumnSizingChange({});
    });

    expect(readStoredJson(SIZING_KEY)).toEqual({
      railcar: 310,
    });
  });

  it("applies the other view's widths when it mounts again", () => {
    const rail = mountLayout(RAIL_COLUMNS);
    act(() => {
      rail.result.current.onColumnSizingChange({ railcar: 310 });
    });
    rail.unmount();

    const truck = mountLayout(TRUCK_COLUMNS);
    act(() => {
      truck.result.current.onColumnSizingChange({ plate: 220 });
    });
    expect(truck.result.current.columnSizing).toEqual({ plate: 220 });
    truck.unmount();

    const railAgain = mountLayout(RAIL_COLUMNS);
    expect(railAgain.result.current.columnSizing).toEqual({ railcar: 310 });
  });

  it("ignores stored widths for columns this view does not have", () => {
    window.localStorage.setItem(SIZING_KEY, JSON.stringify({ railcar: 310, plate: 220 }));

    const truck = mountLayout(TRUCK_COLUMNS);

    expect(truck.result.current.columnSizing).toEqual({ plate: 220 });
  });
});

describe("a column that appears after the layout mounted", () => {
  const OPEN_COLUMNS: ColumnDef<Row>[] = [{ accessorKey: "name" }, { accessorKey: "driver" }];
  const ALL_COLUMNS: ColumnDef<Row>[] = [{ accessorKey: "name" }, { accessorKey: "status" }, { accessorKey: "driver" }];

  function mountSwitchableLayout() {
    return renderHook(
      ({ columns }: { columns: ColumnDef<Row>[] }) =>
        useReaderColumnLayout({
          callerColumns: columns,
          initialVisibility: undefined,
          tableId: TABLE_ID,
          storageKeyPrefix: STORAGE_KEY_PREFIX,
        }),
      { initialProps: { columns: OPEN_COLUMNS } },
    );
  }

  it("applies its saved width as soon as it appears", () => {
    window.localStorage.setItem(SIZING_KEY, JSON.stringify({ status: 150, driver: 180 }));
    const layout = mountSwitchableLayout();
    expect(layout.result.current.columnSizing).toEqual({ driver: 180 });

    layout.rerender({ columns: ALL_COLUMNS });

    expect(layout.result.current.columnSizing).toEqual({
      status: 150,
      driver: 180,
    });
  });

  it("keeps its saved width when another column is resized afterwards", () => {
    window.localStorage.setItem(SIZING_KEY, JSON.stringify({ status: 150 }));
    const layout = mountSwitchableLayout();
    layout.rerender({ columns: ALL_COLUMNS });

    act(() => {
      layout.result.current.onColumnSizingChange((sizing) => ({
        ...sizing,
        driver: 200,
      }));
    });

    expect(readStoredJson(SIZING_KEY)).toEqual({
      status: 150,
      driver: 200,
    });
  });

  it("keeps the width of a column that is not shown yet when another is resized", () => {
    window.localStorage.setItem(SIZING_KEY, JSON.stringify({ status: 150 }));
    const layout = mountSwitchableLayout();

    act(() => {
      layout.result.current.onColumnSizingChange({ driver: 200 });
    });

    expect(readStoredJson(SIZING_KEY)).toEqual({
      status: 150,
      driver: 200,
    });
  });
});

describe("column visibility shared by views with different columns", () => {
  it("keeps the other view's hidden columns when this view hides one", () => {
    window.localStorage.setItem(VISIBILITY_KEY, JSON.stringify({ railcar: false }));

    const truck = mountLayout(TRUCK_COLUMNS);
    act(() => {
      truck.result.current.onColumnVisibilityChange({ plate: false });
    });

    expect(readStoredJson(VISIBILITY_KEY)).toEqual({
      railcar: false,
      plate: false,
    });
  });

  it("forgets only this view's choice when this view shows its column again", () => {
    window.localStorage.setItem(VISIBILITY_KEY, JSON.stringify({ railcar: false, plate: false }));

    const truck = mountLayout(TRUCK_COLUMNS);
    act(() => {
      truck.result.current.onColumnVisibilityChange({ plate: true });
    });

    expect(readStoredJson(VISIBILITY_KEY)).toEqual({
      railcar: false,
      plate: true,
    });
  });
});

describe("column pins", () => {
  const DEFAULT_PINS = { left: ["name"], right: [] };

  it("remembers chosen pins and reads them back on the next mount", () => {
    const layout = mountLayout(TRUCK_COLUMNS);
    expect(layout.result.current.columnPinning).toEqual(DEFAULT_PINS);

    act(() => {
      layout.result.current.onColumnPinningChange({ left: ["name", "plate"], right: [] });
    });
    expect(readStoredJson(PINNING_KEY)).toEqual({ left: ["name", "plate"], right: [] });
    layout.unmount();

    expect(mountLayout(TRUCK_COLUMNS).result.current.columnPinning).toEqual({ left: ["name", "plate"], right: [] });
  });

  it("stores nothing chosen once the pins are back on the table's defaults", () => {
    const layout = mountLayout(TRUCK_COLUMNS);
    act(() => {
      layout.result.current.onColumnPinningChange({ left: ["name", "plate"], right: [] });
    });
    act(() => {
      layout.result.current.onColumnPinningChange(DEFAULT_PINS);
    });

    expect(window.localStorage.getItem(PINNING_KEY)).toBe("");
    expect(layout.result.current.columnPinning).toEqual(DEFAULT_PINS);
  });
});
