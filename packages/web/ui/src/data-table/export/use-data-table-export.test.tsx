/**
 * What: a table's export from its button to its file. CSV is written here;
 * Excel only through the writer the host plugs in, and a host without one is
 * never offered it. An export stops at 10,000 rows, still downloads, and says
 * it was cut short.
 * Why: this package must stay free of any workbook engine, and a reader must
 * never mistake the first 10,000 rows for the whole list.
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DataTableExportButton } from "./data-table-export-button.js";
import { DataTableExportDialog } from "./data-table-export-dialog.js";
import type { DataTableWorkbookWriter } from "./export-types.js";
import { DATA_TABLE_EXPORT_MAX_ROWS, fetchExportPages } from "./fetch-export-pages.js";
import { useDataTableExport } from "./use-data-table-export.js";

type Order = { readonly number: number; readonly customer: string };
type SavedFile = { readonly name: string; readonly blob: Blob };

const TRUNCATED = "The file stopped at the first 10,000 rows. Narrow the filters or dates to export the rest.";

/** A list endpoint holding `total` orders, served one page at a time. */
function ordersEndpoint(total: number) {
  return vi.fn((page: number, perPage: number) => {
    const start = (page - 1) * perPage;
    const items = Array.from({ length: Math.max(0, Math.min(perPage, total - start)) }, (_, index): Order => ({
      number: start + index + 1,
      customer: "North Mill, East",
    }));
    return Promise.resolve({ items, meta: { total } });
  });
}

function OrdersExport({
  fetchPage,
  total,
  writeWorkbook,
}: {
  readonly fetchPage: ReturnType<typeof ordersEndpoint>;
  readonly total: number;
  readonly writeWorkbook?: DataTableWorkbookWriter;
}) {
  const tableExport = useDataTableExport<Order>({
    fileName: "orders",
    columns: [
      { id: "number", header: "Number", value: (order) => order.number },
      { id: "customer", header: "Customer", value: (order) => order.customer },
    ],
    loadRows: () => fetchExportPages(fetchPage),
    total,
    ...(writeWorkbook === undefined ? {} : { writeWorkbook }),
  });
  return (
    <>
      <DataTableExportButton {...tableExport.buttonProps} />
      <DataTableExportDialog {...tableExport.dialogProps} />
    </>
  );
}

const savedFiles: SavedFile[] = [];

/** Records each download by the name on its link instead of saving it. */
function recordDownloads(): void {
  let latest: Blob | undefined;
  vi.stubGlobal("URL", {
    createObjectURL: (object: Blob | MediaSource): string => {
      latest = object instanceof Blob ? object : undefined;
      return "blob:export";
    },
    revokeObjectURL: () => undefined,
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (latest !== undefined) savedFiles.push({ name: this.download, blob: latest });
  });
}

/** The saved file's lines, without the byte order mark that leads it. */
async function readSavedLines(): Promise<string[]> {
  const [file] = savedFiles;
  if (file === undefined) throw new Error("Expected a download.");
  const reader = new FileReader();
  const loaded = new Promise((resolve) => {
    reader.addEventListener("load", resolve);
  });
  reader.readAsText(file.blob);
  await loaded;
  if (typeof reader.result !== "string") throw new Error("Expected the file as text.");
  return reader.result.split("\r\n");
}

function openExport(): void {
  fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
}

/** The dialog's own Export CSV, not the toolbar button that opened it. */
function generate(name = "Export CSV"): void {
  const button = screen.getAllByRole("button", { name }).find((candidate) => candidate.closest('[role="dialog"]'));
  if (button === undefined) throw new Error("Expected the dialog's export button.");
  fireEvent.click(button);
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

beforeEach(() => {
  savedFiles.length = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  recordDownloads();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("exporting CSV", () => {
  it("downloads every page of the list as one dated file and closes the dialog", async () => {
    const fetchPage = ordersEndpoint(150);
    render(<OrdersExport fetchPage={fetchPage} total={150} />);

    openExport();
    generate();

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(savedFiles.map((file) => file.name)).toEqual(["orders-2026-11-30.csv"]);
    const lines = await readSavedLines();
    expect(lines.slice(0, 2)).toEqual(["Number,Customer", '1,"North Mill, East"']);
    expect(lines.filter((line) => line !== "")).toHaveLength(151);
  });

  it("writes only the checked columns", async () => {
    render(<OrdersExport fetchPage={ordersEndpoint(1)} total={1} />);

    openExport();
    fireEvent.click(screen.getByRole("checkbox", { name: "Customer" }));
    generate();

    await waitFor(() => {
      expect(savedFiles).toHaveLength(1);
    });
    expect((await readSavedLines()).slice(0, 2)).toEqual(["Number", "1"]);
  });

  it("downloads nothing and says so when no row matches", async () => {
    render(<OrdersExport fetchPage={ordersEndpoint(0)} total={5} />);

    openExport();
    generate();

    expect(await screen.findByText("No rows match these options. Change them and export again.")).toBeDefined();
    expect(savedFiles).toEqual([]);
  });
});

describe("the 10,000 row cap", () => {
  it("stops at 10,000 rows, still downloads them, and keeps the dialog open to say so", async () => {
    const fetchPage = ordersEndpoint(DATA_TABLE_EXPORT_MAX_ROWS + 1);
    render(<OrdersExport fetchPage={fetchPage} total={DATA_TABLE_EXPORT_MAX_ROWS + 1} />);

    openExport();
    expect(screen.getByText("Exports stop at the first 10,000 rows.")).toBeDefined();
    generate();

    expect(await screen.findByText(TRUNCATED)).toBeDefined();
    expect(fetchPage).toHaveBeenCalledTimes(100);
    const rows = (await readSavedLines()).slice(1).filter((line) => line !== "");
    expect(rows).toHaveLength(10_000);
    expect(rows.at(-1)).toBe('10000,"North Mill, East"');
  });

  it("neither warns nor cuts a list of exactly 10,000 rows", async () => {
    const total = DATA_TABLE_EXPORT_MAX_ROWS;
    render(<OrdersExport fetchPage={ordersEndpoint(total)} total={total} />);

    openExport();
    expect(screen.queryByText("Exports stop at the first 10,000 rows.")).toBeNull();
    generate();

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(savedFiles).toHaveLength(1);
  });
});

describe("the pluggable workbook writer", () => {
  it("offers no Excel without one", () => {
    render(<OrdersExport fetchPage={ordersEndpoint(1)} total={1} />);

    openExport();

    expect(screen.queryByRole("radio", { name: "Excel (.xlsx)" })).toBeNull();
  });

  it("hands the finished sheet to the host's writer and downloads nothing itself", async () => {
    const writeWorkbook = vi.fn<DataTableWorkbookWriter>(() => Promise.resolve());
    render(<OrdersExport fetchPage={ordersEndpoint(2)} total={2} writeWorkbook={writeWorkbook} />);

    openExport();
    fireEvent.click(screen.getByRole("radio", { name: "Excel (.xlsx)" }));
    generate("Export Excel");

    await waitFor(() => {
      expect(writeWorkbook).toHaveBeenCalledExactlyOnceWith({
        filename: "orders-2026-11-30.xlsx",
        headers: ["Number", "Customer"],
        rows: [
          [1, "North Mill, East"],
          [2, "North Mill, East"],
        ],
      });
    });
    expect(savedFiles).toEqual([]);
  });

  it("says the file could not be built when the writer fails", async () => {
    render(
      <OrdersExport
        fetchPage={ordersEndpoint(1)}
        total={1}
        writeWorkbook={() => Promise.reject(new Error("engine unavailable"))}
      />,
    );

    openExport();
    fireEvent.click(screen.getByRole("radio", { name: "Excel (.xlsx)" }));
    generate("Export Excel");

    expect(await screen.findByText("The Excel file could not be built. Try again or choose CSV.")).toBeDefined();
  });
});
