/**
 * What: every ordinary column is the reader's to resize, never below the shared minimum; the
 * selection, actions, and "fit" columns keep their width. A width the reader
 * dragged wins over a column's size or meta.width and is held exactly, while
 * every other column keeps its declared minimum and fill columns take the
 * spare width.
 * Why: a dragged column edge must land where the reader let it go, without
 * the rest of the table jumping, and header and body must stay aligned.
 */
import {
  type ColumnDef,
  type ColumnSizingState,
  createTable,
  getCoreRowModel,
  type TableState,
} from "@tanstack/react-table";
import { describe, expect, it } from "vitest";

import { withColumnRoles } from "./column-roles.js";
import {
  clampColumnWidth,
  clampStoredColumnSizing,
  MIN_RESIZED_COLUMN_WIDTH,
  mergeReaderSizing,
  pickReaderSizing,
  readResizableColumnIds,
  withColumnResizing,
} from "./column-sizing.js";
import { readColumnWidth, readColumnWidthStyle } from "./data-table.js";

type Row = { name: string; status: string; notes: string };

const COLUMNS: ColumnDef<Row>[] = [
  { id: "select" },
  { accessorKey: "name" },
  { id: "status", accessorKey: "status", minSize: 96 },
  { id: "badge", meta: { width: "fit" } },
  { id: "notes", accessorKey: "notes", meta: { width: { fillShare: 1 } } },
  { id: "actions" },
];

function headlessTable(columns: ColumnDef<Row>[], columnSizing: ColumnSizingState) {
  const sized = withColumnResizing(withColumnRoles(columns));
  const table = createTable<Row>({
    data: [],
    columns: sized,
    getCoreRowModel: getCoreRowModel(),
    state: { columnSizing },
    onStateChange: () => undefined,
    renderFallbackValue: null,
  });
  table.setOptions((options) => ({
    ...options,
    state: { ...table.initialState, columnSizing } satisfies TableState,
  }));
  return table;
}

function columnOf(table: ReturnType<typeof headlessTable>, id: string) {
  const column = table.getColumn(id);
  if (column === undefined) throw new Error(`no column ${id}`);
  return column;
}

describe("withColumnResizing", () => {
  it("lets the reader resize only ordinary columns", () => {
    const sized = withColumnResizing(withColumnRoles(COLUMNS));

    expect([...readResizableColumnIds(sized)]).toEqual(["name", "status", "notes"]);
  });

  it("floors a resizable column at the shared minimum unless the caller chose a minimum", () => {
    const sized = withColumnResizing(withColumnRoles(COLUMNS));

    expect(sized[1]?.minSize).toBe(MIN_RESIZED_COLUMN_WIDTH);
    expect(sized[2]?.minSize).toBe(96);
    expect(sized[0]?.minSize).toBeUndefined();
  });

  it("keeps only resizable columns' widths", () => {
    const resizable = readResizableColumnIds(withColumnResizing(withColumnRoles(COLUMNS)));

    expect(pickReaderSizing({ name: 200, actions: 90, gone: 120 }, resizable)).toEqual({ name: 200 });
  });

  it("keeps stored widths of columns this view lacks and takes this view's own", () => {
    expect(
      mergeReaderSizing({
        stored: { name: 100, plate: 150, railcar: 310 },
        current: { name: 200, actions: 90 },
        resizableIds: new Set(["name", "plate"]),
      }),
    ).toEqual({ railcar: 310, name: 200 });
  });
});

describe("clampColumnWidth", () => {
  it("rounds to whole pixels and never goes below the minimum", () => {
    expect(clampColumnWidth(180.6, 64)).toBe(181);
    expect(clampColumnWidth(12, 64)).toBe(64);
  });
});

describe("readColumnWidth with reader widths", () => {
  it("prefers the reader's width over the column's size and meta.width", () => {
    const table = headlessTable(COLUMNS, { name: 220, notes: 300 });
    const visible = table.getVisibleLeafColumns();
    const sizing = table.getState().columnSizing;

    expect(readColumnWidth(columnOf(table, "name"), visible, sizing)).toBe(220);
    expect(readColumnWidth(columnOf(table, "notes"), visible, sizing)).toBe(300);
    expect(readColumnWidth(columnOf(table, "status"), visible, sizing)).toBe(150);
    expect(readColumnWidth(columnOf(table, "badge"), visible, sizing)).toBe(1);
  });

  it("never reads a reader width below the column's minimum", () => {
    const table = headlessTable(COLUMNS, { name: 10 });

    expect(readColumnWidth(columnOf(table, "name"), table.getVisibleLeafColumns(), table.getState().columnSizing)).toBe(
      MIN_RESIZED_COLUMN_WIDTH,
    );
  });

  it("holds a resized column at its width while enforcing minWidth floors on every column", () => {
    const table = headlessTable(COLUMNS, { name: 220 });

    expect(readColumnWidthStyle(columnOf(table, "name"), table)).toEqual({
      width: 220,
      minWidth: 220,
      maxWidth: 220,
      overflow: "hidden",
      textOverflow: "ellipsis",
    });
    expect(readColumnWidthStyle(columnOf(table, "status"), table)).toEqual({
      width: 150,
      minWidth: 96,
    });
    expect(readColumnWidthStyle(columnOf(table, "notes"), table)).toEqual({
      width: "100%",
      minWidth: MIN_RESIZED_COLUMN_WIDTH,
    });
  });

  it("never applies ellipsis to a noClip column even when resized", () => {
    const cols: ColumnDef<Row>[] = [
      {
        id: "gross",
        accessorKey: "name",
        size: 100,
        minSize: 94,
        meta: { noClip: true, align: "right" },
      },
    ];
    const table = headlessTable(cols, { gross: 120 });

    expect(readColumnWidthStyle(columnOf(table, "gross"), table)).toEqual({
      width: 120,
      minWidth: 120,
    });
  });
});

describe("columns that are not the reader's to resize", () => {
  it("skips a gutter with an empty header and a column pinned to a fixed width", () => {
    const sized = withColumnResizing<Row>([
      { id: "name", accessorKey: "name", header: "Name" },
      { id: "gutter", header: "", meta: { label: "Standing Change" } },
      { id: "pinned", header: "Pinned", size: 40, maxSize: 40 },
      { id: "roomy", header: "Roomy", maxSize: 400 },
    ]);

    expect([...readResizableColumnIds(sized)]).toEqual(["name", "roomy"]);
  });
});

describe("clampStoredColumnSizing", () => {
  it("raises a saved width to its column's minimum and leaves the rest alone", () => {
    const sized = withColumnResizing(withColumnRoles(COLUMNS));

    expect(clampStoredColumnSizing({ name: 46, status: 90, notes: 240, gone: 12 }, sized)).toEqual({
      name: MIN_RESIZED_COLUMN_WIDTH,
      status: 96,
      notes: 240,
      gone: 12,
    });
  });
});
