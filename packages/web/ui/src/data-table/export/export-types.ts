import type { DataTableExportCellValue, DataTableExportColumn } from "./build-csv.js";
import type { DataTableExportRequest } from "./export-date-range.js";
import type { DataTableExportFormat } from "./export-file-name.js";
import type { DataTableExportRows } from "./fetch-export-pages.js";

/**
 * Writes an Excel workbook download from a finished sheet: the file name with
 * its extension, the header row, and the cell values under it. This package
 * never builds a workbook, so a host plugs in the engine it already ships and
 * a host without one offers CSV alone.
 */
export type DataTableWorkbookWriter = (file: {
  readonly filename: string;
  readonly headers: readonly string[];
  readonly rows: readonly (readonly DataTableExportCellValue[])[];
}) => Promise<void>;

/** The date column a table's export can narrow by, and whether it must. */
export type DataTableExportDateRangeOption = {
  readonly columnId: string;
  /** The range's label in the dialog, such as "Created". */
  readonly label: string;
  /** True for large lists: Generate waits for a range, starting on the last 30 days. */
  readonly required: boolean;
};

/** What the dialog hands back on Generate. */
export type DataTableExportSelection = {
  readonly format: DataTableExportFormat;
  /** Checked column ids in column order. */
  readonly columnIds: readonly string[];
  /** Picked days as `YYYY-MM-DD`, both ends included; absent when none. */
  readonly dateRange?: { readonly from: string; readonly to: string };
};

/**
 * How a Generate ended: the file downloaded, the file downloaded but the row
 * cap cut it short, or nothing matched and nothing downloaded.
 */
export type DataTableExportOutcome = "downloaded" | "truncated" | "empty";

export type DataTableExportButtonProps = {
  readonly onClick: () => void;
  readonly disabled?: boolean;
};

/** One choice the dialog lists. */
export type DataTableExportOption = {
  readonly id: string;
  readonly label: string;
};

export type DataTableExportDialogProps = {
  readonly open: boolean;
  /** Every exportable column, in table order. */
  readonly columns: readonly DataTableExportOption[];
  /**
   * Columns hidden in the table right now. They stay listed so an export can
   * still reach them, but start unchecked, so the default export matches what
   * the table shows.
   */
  readonly hiddenColumnIds?: readonly string[] | undefined;
  /** Present: the dialog asks for a date range on this column. */
  readonly dateRange?: DataTableExportDateRangeOption | undefined;
  /** True when Excel is offered beside CSV. */
  readonly offersExcel: boolean;
  /** Says exports stop at the row cap; set when the table matches more. */
  readonly rowCapNote: boolean;
  /**
   * Exports the selection. A promise keeps Generate busy until it settles; a
   * rejection keeps the dialog open with an error, "empty" with a warning,
   * and "truncated" with a note that the file stopped at the row cap.
   */
  readonly onGenerate: (
    selection: DataTableExportSelection,
  ) => DataTableExportOutcome | Promise<DataTableExportOutcome>;
  readonly onCancel: () => void;
};

export type UseDataTableExportOptions<Row> = {
  /** Base file name without extension, such as "orders"; the file is dated. */
  readonly fileName: string;
  /** Every exportable column, in table order. */
  readonly columns: readonly DataTableExportColumn<Row>[];
  /** Columns the table hides right now; listed, starting unchecked. */
  readonly hiddenColumnIds?: readonly string[] | undefined;
  /**
   * Every row the table represents under its current filters and sort, across
   * all of its pages, narrowed by the request's date range when one is set.
   * Usually `fetchExportPages` over the table's own list query.
   */
  readonly loadRows: (request: DataTableExportRequest) => Promise<DataTableExportRows<Row>>;
  /** The table's current match count: 0 disables the button; above the cap shows the cap note. */
  readonly total?: number | undefined;
  /** Offers a date range on this column; `required` for large lists. */
  readonly dateRange?: DataTableExportDateRangeOption | undefined;
  /** Present: Excel is offered beside CSV and written by this. */
  readonly writeWorkbook?: DataTableWorkbookWriter | undefined;
};

export type DataTableExport = {
  /** Opens the export dialog. */
  readonly openDialog: () => void;
  /** Spread onto `DataTableExportButton`. */
  readonly buttonProps: DataTableExportButtonProps;
  /** Spread onto `DataTableExportDialog`. */
  readonly dialogProps: DataTableExportDialogProps;
};
