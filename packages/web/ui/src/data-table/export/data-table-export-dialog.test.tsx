/** @vitest-environment jsdom */
// The shared Export CSV dialog: CSV (and Excel only when the caller can
// write one), Columns to Include with hidden columns unchecked, an optional
// or required date range, the row-cap note, and a selection that matches no
// row keeping the dialog open with a warning.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DataTableExportProvider } from "./data-table-export-availability.js";
import { DataTableExportButton } from "./data-table-export-button.js";
import { DataTableExportDialog } from "./data-table-export-dialog.js";
import type {
  DataTableExportDialogProps,
  DataTableExportOutcome,
  DataTableWorkbookWriter,
  UseDataTableExportOptions,
} from "./export-types.js";
import { useDataTableExport } from "./use-data-table-export.js";

const COLUMNS = [
  { id: "name", label: "Name" },
  { id: "asset", label: "Asset" },
  { id: "due", label: "Due" },
];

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
  Element.prototype.scrollIntoView = () => undefined;
  // Today is 30 November 2026, so a required range starts on 1 November.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderDialog(props: Partial<DataTableExportDialogProps> = {}): DataTableExportDialogProps {
  const all: DataTableExportDialogProps = {
    open: true,
    columns: COLUMNS,
    offersExcel: true,
    rowCapNote: false,
    onGenerate: vi.fn((): DataTableExportOutcome => "downloaded"),
    onCancel: vi.fn(),
    ...props,
  };
  render(<DataTableExportDialog {...all} />);
  return all;
}

function generateButton(name = "Export CSV"): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("DataTableExportDialog", () => {
  it("is titled Export CSV, says it uses the table's filters, and starts on CSV", () => {
    renderDialog();

    expect(screen.getByRole("dialog", { name: "Export CSV" })).toBeDefined();
    expect(screen.getByText("The file uses the table's current filters and sort.")).toBeDefined();
    expect(screen.getByRole("radio", { name: "CSV" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Excel (.xlsx)" })).toBeDefined();
    expect(generateButton()).toBeDefined();
  });

  it("offers no Excel without a workbook writer", () => {
    renderDialog({ offersExcel: false });

    expect(screen.queryByRole("radio", { name: "Excel (.xlsx)" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "CSV" })).toBeNull();
    expect(generateButton()).toBeDefined();
  });

  it("renames Generate for Excel and hands back the format", () => {
    const { onGenerate } = renderDialog();

    fireEvent.click(screen.getByRole("radio", { name: "Excel (.xlsx)" }));
    fireEvent.click(generateButton("Export Excel"));

    expect(onGenerate).toHaveBeenCalledWith(expect.objectContaining({ format: "xlsx" }));
  });

  it("lists hidden columns unchecked and hands back checked ids in column order", () => {
    const { onGenerate } = renderDialog({ hiddenColumnIds: ["asset"] });

    expect(screen.getByRole("checkbox", { name: "Asset" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("checkbox", { name: "Name" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(generateButton());

    expect(onGenerate).toHaveBeenCalledWith({
      format: "csv",
      columnIds: ["name", "due"],
    });
  });

  it("blocks Generate with no column checked", () => {
    renderDialog({ columns: [{ id: "name", label: "Name" }] });

    fireEvent.click(screen.getByRole("checkbox", { name: "Name" }));

    expect(generateButton().hasAttribute("disabled")).toBe(true);
  });

  it("starts a required range on the last 30 days and hands it back", () => {
    const { onGenerate } = renderDialog({
      dateRange: { columnId: "createdAt", label: "Created", required: true },
    });

    expect(screen.getByText("Pick the first and last day to export.")).toBeDefined();
    fireEvent.click(generateButton());

    expect(onGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        dateRange: { from: "2026-11-01", to: "2026-11-30" },
      }),
    );
  });

  it("blocks Generate until a required range has both days", () => {
    const { onGenerate } = renderDialog({
      dateRange: { columnId: "createdAt", label: "Created", required: true },
    });

    fireEvent.click(screen.getByRole("button", { name: "Clear Dates" }));

    expect(screen.getByRole("alert").textContent).toBe("Pick a first and last day to export.");
    expect(generateButton().hasAttribute("disabled")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /November 10/ }));

    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(generateButton());
    expect(onGenerate).toHaveBeenCalledWith(
      expect.objectContaining({
        dateRange: { from: "2026-11-10", to: "2026-11-10" },
      }),
    );
  });

  it("lets an optional range stay empty", () => {
    const { onGenerate } = renderDialog({
      dateRange: { columnId: "createdAt", label: "Created", required: false },
    });

    expect(screen.getByText("Leave empty to export every day.")).toBeDefined();
    expect(screen.getByText("No dates picked")).toBeDefined();
    fireEvent.click(generateButton());

    expect(onGenerate).toHaveBeenCalledWith({
      format: "csv",
      columnIds: ["name", "asset", "due"],
    });
  });

  it("stays open with a warning when the selection matches no row", () => {
    const { onCancel } = renderDialog({
      onGenerate: vi.fn((): DataTableExportOutcome => "empty"),
    });

    fireEvent.click(generateButton());

    expect(screen.getByRole("alert").textContent).toBe("No rows match these options. Change them and export again.");
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("warns after an async export that matches no row", async () => {
    renderDialog({
      onGenerate: vi.fn((): Promise<DataTableExportOutcome> => Promise.resolve("empty")),
    });

    fireEvent.click(generateButton());

    expect(await screen.findByText("No rows match these options. Change them and export again.")).toBeDefined();
    await waitFor(() => {
      expect(generateButton().hasAttribute("disabled")).toBe(false);
    });
  });

  it("says the file stopped at the row cap after a cut-short download", async () => {
    renderDialog({
      onGenerate: vi.fn((): Promise<DataTableExportOutcome> => Promise.resolve("truncated")),
    });

    fireEvent.click(generateButton());

    expect((await screen.findByRole("status")).textContent).toBe(
      "The file stopped at the first 10,000 rows. Narrow the filters or dates to export the rest.",
    );
    // The footer Cancel now reads Close; the dialog's corner X is also named
    // Close, so pick the footer button by its slot.
    const footerClose = screen
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.getAttribute("data-slot") === "dialog-cancel");
    expect(footerClose).toBeDefined();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("says the Excel file could not be built when the export fails", async () => {
    renderDialog({ onGenerate: vi.fn(() => Promise.reject(new Error("x"))) });

    fireEvent.click(screen.getByRole("radio", { name: "Excel (.xlsx)" }));
    fireEvent.click(generateButton("Export Excel"));

    expect(await screen.findByText("The Excel file could not be built. Try again or choose CSV.")).toBeDefined();
  });

  it("notes the row cap only when asked", () => {
    renderDialog({ rowCapNote: true });

    expect(screen.getByText("Exports stop at the first 10,000 rows.")).toBeDefined();
  });

  it("leaves the row cap note out by default", () => {
    renderDialog();

    expect(screen.queryByText("Exports stop at the first 10,000 rows.")).toBeNull();
  });

  it("calls onCancel from Cancel", () => {
    const { onCancel } = renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

type Row = { readonly name: string; readonly hours: number };

function ExportHarness({
  loadRows,
  writeWorkbook,
  total,
}: {
  readonly loadRows: UseDataTableExportOptions<Row>["loadRows"];
  readonly writeWorkbook: DataTableWorkbookWriter;
  readonly total: number;
}) {
  const tableExport = useDataTableExport<Row>({
    fileName: "orders",
    columns: [
      { id: "name", header: "Name", value: (row) => row.name },
      { id: "hours", header: "Hours", value: (row) => row.hours },
    ],
    loadRows,
    total,
    dateRange: { columnId: "createdAt", label: "Created", required: true },
    writeWorkbook,
  });
  return (
    <>
      <button type="button" {...tableExport.buttonProps}>
        Open Export
      </button>
      <DataTableExportDialog {...tableExport.dialogProps} />
    </>
  );
}

describe("useDataTableExport", () => {
  it("asks for the picked range on its column and writes a dated workbook", async () => {
    const loadRows = vi.fn(() =>
      Promise.resolve({
        rows: [{ name: "Pump", hours: 4 }],
        truncated: false,
      }),
    );
    const writeWorkbook = vi.fn<DataTableWorkbookWriter>(() => Promise.resolve());
    render(<ExportHarness loadRows={loadRows} writeWorkbook={writeWorkbook} total={20_000} />);

    fireEvent.click(screen.getByRole("button", { name: "Open Export" }));
    expect(await screen.findByText("Exports stop at the first 10,000 rows.")).toBeDefined();
    fireEvent.click(screen.getByRole("radio", { name: "Excel (.xlsx)" }));
    fireEvent.click(generateButton("Export Excel"));

    await waitFor(() => {
      expect(writeWorkbook).toHaveBeenCalledTimes(1);
    });
    expect(loadRows).toHaveBeenCalledWith({
      dateRange: {
        columnId: "createdAt",
        from: "2026-11-01",
        to: "2026-11-30",
      },
    });
    expect(writeWorkbook).toHaveBeenCalledWith({
      filename: "orders-2026-11-30.xlsx",
      headers: ["Name", "Hours"],
      rows: [["Pump", 4]],
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("disables the button when the table matches nothing", () => {
    render(
      <ExportHarness
        loadRows={() => Promise.resolve({ rows: [], truncated: false })}
        writeWorkbook={() => Promise.resolve()}
        total={0}
      />,
    );

    expect(screen.getByRole("button", { name: "Open Export" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("DataTableExportProvider", () => {
  it("hides DataTableExportButton and DataTableExportDialog while disabled", () => {
    render(
      <DataTableExportProvider enabled={false}>
        <DataTableExportButton onClick={() => undefined} />
        <DataTableExportDialog
          open
          columns={COLUMNS}
          offersExcel={false}
          rowCapNote={false}
          onGenerate={() => "downloaded"}
          onCancel={() => undefined}
        />
      </DataTableExportProvider>,
    );

    expect(screen.queryByRole("button", { name: "Export CSV" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("renders DataTableExportButton and DataTableExportDialog while enabled", () => {
    const { rerender } = render(
      <DataTableExportProvider enabled>
        <DataTableExportButton onClick={() => undefined} />
        <DataTableExportDialog
          open={false}
          columns={COLUMNS}
          offersExcel={false}
          rowCapNote={false}
          onGenerate={() => "downloaded"}
          onCancel={() => undefined}
        />
      </DataTableExportProvider>,
    );

    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDefined();

    rerender(
      <DataTableExportProvider enabled>
        <DataTableExportButton onClick={() => undefined} />
        <DataTableExportDialog
          open
          columns={COLUMNS}
          offersExcel={false}
          rowCapNote={false}
          onGenerate={() => "downloaded"}
          onCancel={() => undefined}
        />
      </DataTableExportProvider>,
    );

    expect(screen.getByRole("dialog", { name: "Export CSV" })).toBeDefined();
  });
});
