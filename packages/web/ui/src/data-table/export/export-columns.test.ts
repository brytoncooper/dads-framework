import { type ColumnDef, createTable, getCoreRowModel, type Table, type TableState } from "@tanstack/react-table";
import { describe, expect, it } from "vitest";

import { manualSortPlaceholderAccessor } from "../lib/manual-sort-accessor.js";
import type { DataTableExportColumn } from "./build-csv.js";
import { exportColumnsFromTable } from "./export-columns.js";

type Row = {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly active: boolean;
  readonly dueOn: string;
  readonly createdAt: string;
  readonly closedAt: Date | null;
  readonly tags: readonly string[];
  readonly hours: number;
  readonly note: string;
};

const ROW: Row = {
  id: "row-1",
  name: "North Pump",
  status: "OPEN",
  active: true,
  dueOn: "2026-11-05",
  createdAt: "2026-11-05T15:04:00.000Z",
  closedAt: null,
  tags: ["WET", "LOUD"],
  hours: 12,
  note: "Check seals",
};

const TAG_OPTIONS = [
  { label: "Wet Area", value: "WET" },
  { label: "Loud", value: "LOUD" },
];

const COLUMNS: ColumnDef<Row>[] = [
  { id: "select", header: () => null, enableHiding: false },
  { accessorKey: "name", header: "Name" },
  {
    accessorKey: "status",
    header: () => "Status",
    meta: {
      label: "Status",
      options: [
        { label: "Open", value: "OPEN" },
        { label: "Closed", value: "CLOSED" },
      ],
    },
  },
  { accessorKey: "active", header: "Active" },
  { accessorKey: "dueOn", meta: { label: "Due" } },
  { accessorKey: "createdAt", meta: { label: "Created" } },
  { accessorKey: "closedAt", meta: { label: "Closed" } },
  { accessorKey: "tags", meta: { label: "Tags", options: TAG_OPTIONS } },
  {
    accessorKey: "hours",
    meta: { label: "Hours", exportValue: (row) => `${String(row.hours)} h` },
  },
  { accessorKey: "id", meta: { label: "Id", exportable: false } },
  { accessorKey: "note", header: "Note" },
  { id: "actions", cell: () => null },
];

function tableOf(state: Partial<TableState> = {}, columns: ColumnDef<Row>[] = COLUMNS): Table<Row> {
  const table = createTable<Row>({
    data: [ROW],
    columns,
    getCoreRowModel: getCoreRowModel(),
    state: {},
    onStateChange: () => undefined,
    renderFallbackValue: null,
  });
  table.setOptions((previous) => ({
    ...previous,
    state: { ...table.initialState, ...state },
  }));
  return table;
}

function cells(columns: readonly DataTableExportColumn<Row>[]) {
  return Object.fromEntries(columns.map((column) => [column.id, column.value(ROW)]));
}

describe("exportColumnsFromTable", () => {
  it("skips display-only and opted-out columns and keeps the rest in order", () => {
    const { columns } = exportColumnsFromTable(tableOf(), {
      timeZone: "UTC",
    });

    expect(columns.map((column) => column.id)).toEqual([
      "name",
      "status",
      "active",
      "dueOn",
      "createdAt",
      "closedAt",
      "tags",
      "hours",
      "note",
    ]);
    expect(columns.map((column) => column.header)).toEqual([
      "Name",
      "Status",
      "Active",
      "Due",
      "Created",
      "Closed",
      "Tags",
      "Hours",
      "Note",
    ]);
  });

  it("reads option labels, yes or no, dates, lists, and exportValue", () => {
    const { columns } = exportColumnsFromTable(tableOf(), {
      timeZone: "UTC",
    });
    const values = cells(columns);

    expect(values["name"]).toBe("North Pump");
    expect(values["status"]).toBe("Open");
    expect(values["active"]).toBe("Yes");
    expect(values["dueOn"]).toBe("Nov 5, 2026");
    expect(values["createdAt"]).toMatch(/^Nov 5, 2026, 3:04\sPM$/);
    expect(values["closedAt"]).toBeUndefined();
    expect(values["tags"]).toBe("Wet Area, Loud");
    expect(values["hours"]).toBe("12 h");
  });

  it("shows date-times in the given zone but date-only days as written", () => {
    const { columns } = exportColumnsFromTable(tableOf(), {
      timeZone: "America/Chicago",
    });
    const values = cells(columns);

    expect(values["dueOn"]).toBe("Nov 5, 2026");
    expect(values["createdAt"]).toMatch(/^Nov 5, 2026, 9:04\sAM$/);
  });

  it("follows the reader's column order and pinning", () => {
    const { columns } = exportColumnsFromTable(
      tableOf({
        columnOrder: ["status", "name"],
        columnPinning: { left: ["note"], right: [] },
      }),
    );

    expect(columns.map((column) => column.id).slice(0, 3)).toEqual(["note", "status", "name"]);
  });

  it("lists hidden columns so the dialog starts them unchecked", () => {
    const { columns, hiddenColumnIds } = exportColumnsFromTable(
      tableOf({ columnVisibility: { note: false, id: false } }),
    );

    expect(columns.some((column) => column.id === "note")).toBe(true);
    expect(hiddenColumnIds).toEqual(["note"]);
  });

  it("skips manual-sort placeholder display columns when meta.exportValue is absent", () => {
    const table = tableOf({}, [
      ...COLUMNS,
      {
        id: "sortableDisplayOnly",
        header: "Sortable Display Only",
        enableSorting: true,
        accessorFn: manualSortPlaceholderAccessor,
      },
      {
        id: "sortableWithExport",
        header: "Sortable With Export",
        enableSorting: true,
        accessorFn: manualSortPlaceholderAccessor,
        meta: { exportValue: (row) => row.name },
      },
    ]);

    const { columns } = exportColumnsFromTable(table);
    const ids = columns.map((column) => column.id);

    expect(ids).not.toContain("sortableDisplayOnly");
    expect(ids).toContain("sortableWithExport");
    expect(columns.find((column) => column.id === "sortableWithExport")?.value(ROW)).toBe("North Pump");
  });
});
