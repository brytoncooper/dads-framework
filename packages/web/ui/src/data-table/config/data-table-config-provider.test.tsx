/**
 * What: a host sets its tables' page size and storage key prefix once; a
 * table's own option beats the provider, the provider beats the Dads default,
 * and with no provider a table opens on 25 rows under `dads.data-table`.
 * Why: hosts differ on both, and a table that ignored either would open on the
 * wrong page size or lose the layouts its readers already saved.
 * @vitest-environment jsdom
 */
import type { ColumnDef } from "@tanstack/react-table";
import { act, cleanup, renderHook } from "@testing-library/react";
import type * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { useDataTable } from "../hooks/use-data-table.js";
import { DataTableConfigProvider, useDataTableConfig } from "./data-table-config-provider.js";
import { DEFAULT_DATA_TABLE_CONFIG } from "./data-table-defaults.js";

type Row = { readonly name: string; readonly status: string };
type TableOverrides = {
  readonly defaultPageSize?: number;
  readonly storageKeyPrefix?: string;
  readonly initialState?: { readonly pagination: { readonly pageIndex: number; readonly pageSize: number } };
};

const ROWS: Row[] = [{ name: "North Mill", status: "Open" }];
const COLUMNS: ColumnDef<Row>[] = [
  { id: "name", accessorKey: "name" },
  { id: "status", accessorKey: "status" },
];

function AcmeHost({ children }: { readonly children: React.ReactNode }) {
  return (
    <DataTableConfigProvider defaultPageSize={50} storageKeyPrefix="acme.data-table">
      {children}
    </DataTableConfigProvider>
  );
}

function mountTable(overrides: TableOverrides = {}, wrapper?: typeof AcmeHost) {
  return renderHook(
    () => useDataTable({ data: ROWS, columns: COLUMNS, pageCount: 1, tableId: "orders", ...overrides }),
    wrapper === undefined ? {} : { wrapper },
  );
}

/** Changes all three remembered parts of the layout, then lists the keys written. */
function readKeysAfterLayoutChange({ result }: ReturnType<typeof mountTable>): string[] {
  act(() => {
    result.current.table.setColumnVisibility({ status: false });
  });
  act(() => {
    result.current.table.setColumnSizing({ name: 240 });
  });
  act(() => {
    result.current.table.setColumnPinning({ left: ["name", "status"], right: [] });
  });
  return Object.keys(window.localStorage).sort();
}

function readPageSize({ result }: ReturnType<typeof mountTable>): number {
  return result.current.table.getState().pagination.pageSize;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("with no DataTableConfigProvider", () => {
  it("reads the Dads defaults", () => {
    expect(DEFAULT_DATA_TABLE_CONFIG).toEqual({ defaultPageSize: 25, storageKeyPrefix: "dads.data-table" });
    expect(renderHook(() => useDataTableConfig()).result.current).toEqual(DEFAULT_DATA_TABLE_CONFIG);
  });

  it("opens a table on 25 rows and saves its layout under dads.data-table", () => {
    const table = mountTable();

    expect(readPageSize(table)).toBe(25);
    expect(readKeysAfterLayoutChange(table)).toEqual([
      "dads.data-table.orders.column-pinning",
      "dads.data-table.orders.column-sizing",
      "dads.data-table.orders.column-visibility",
    ]);
  });
});

describe("under a DataTableConfigProvider", () => {
  it("opens a table on the host's page size and saves its layout under the host's prefix", () => {
    const table = mountTable({}, AcmeHost);

    expect(readPageSize(table)).toBe(50);
    expect(readKeysAfterLayoutChange(table)).toEqual([
      "acme.data-table.orders.column-pinning",
      "acme.data-table.orders.column-sizing",
      "acme.data-table.orders.column-visibility",
    ]);
  });

  it("reads a layout saved under the host's prefix and ignores one saved under another", () => {
    window.localStorage.setItem("dads.data-table.orders.column-visibility", JSON.stringify({ status: false }));
    expect(mountTable({}, AcmeHost).result.current.table.getColumn("status")?.getIsVisible()).toBe(true);

    window.localStorage.setItem("acme.data-table.orders.column-visibility", JSON.stringify({ status: false }));
    expect(mountTable({}, AcmeHost).result.current.table.getColumn("status")?.getIsVisible()).toBe(false);
  });

  it("lets a table's own options win", () => {
    const table = mountTable({ defaultPageSize: 10, storageKeyPrefix: "acme.reports" }, AcmeHost);

    expect(readPageSize(table)).toBe(10);
    expect(readKeysAfterLayoutChange(table).every((key) => key.startsWith("acme.reports.orders."))).toBe(true);
  });

  it("lets a table's initial page size win over every default", () => {
    const initialState = { pagination: { pageIndex: 0, pageSize: 100 } };

    expect(readPageSize(mountTable({ defaultPageSize: 10, initialState }, AcmeHost))).toBe(100);
  });

  it("keeps the settings above for whatever a nested provider leaves out", () => {
    const { result } = renderHook(() => useDataTableConfig(), {
      wrapper: ({ children }: { readonly children: React.ReactNode }) => (
        <AcmeHost>
          <DataTableConfigProvider defaultPageSize={100}>{children}</DataTableConfigProvider>
        </AcmeHost>
      ),
    });

    expect(result.current).toEqual({ defaultPageSize: 100, storageKeyPrefix: "acme.data-table" });
  });

  it("falls back to the Dads default for a setting no provider names", () => {
    const { result } = renderHook(() => useDataTableConfig(), {
      wrapper: ({ children }: { readonly children: React.ReactNode }) => (
        <DataTableConfigProvider storageKeyPrefix="acme.data-table">{children}</DataTableConfigProvider>
      ),
    });

    expect(result.current).toEqual({ defaultPageSize: 25, storageKeyPrefix: "acme.data-table" });
  });
});
