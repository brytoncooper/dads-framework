import { useCallback, useRef, useState } from "react";

import { buildCsv, selectExportColumns } from "./build-csv.js";
import { downloadCsvFile } from "./download-csv-file.js";
import { exportFileName } from "./export-file-name.js";
import type {
  DataTableExport,
  DataTableExportOutcome,
  DataTableExportSelection,
  UseDataTableExportOptions,
} from "./export-types.js";
import { DATA_TABLE_EXPORT_MAX_ROWS } from "./fetch-export-pages.js";

/**
 * Runs a table's export: Generate loads every row the table represents
 * (narrowed by the dialog's date range), builds CSV or Excel from the checked
 * columns, and downloads it.
 *
 * An empty result resolves "empty", so the dialog stays open and warns rather
 * than downloading headers alone. A full file closes the dialog; a file the
 * row cap cut short still downloads, and the dialog stays open to say so. A
 * file finished after the person cancelled still downloads, but never closes
 * a later dialog.
 */
export function useDataTableExport<Row>(options: UseDataTableExportOptions<Row>): DataTableExport {
  const { columns, hiddenColumnIds, total, dateRange, writeWorkbook } = options;
  const [open, setOpen] = useState(false);
  const generationRef = useRef(0);

  const openDialog = useCallback(() => {
    generationRef.current += 1;
    setOpen(true);
  }, []);

  const onCancel = useCallback(() => {
    generationRef.current += 1;
    setOpen(false);
  }, []);

  const onGenerate = async (selection: DataTableExportSelection): Promise<DataTableExportOutcome> => {
    const generation = generationRef.current;
    const outcome = await downloadSelection(options, selection);
    if (outcome === "downloaded" && generationRef.current === generation) setOpen(false);
    return outcome;
  };

  return {
    openDialog,
    buttonProps: { onClick: openDialog, disabled: total === 0 },
    dialogProps: {
      open,
      columns: columns.map(({ id, header }) => ({ id, label: header })),
      hiddenColumnIds,
      dateRange,
      offersExcel: writeWorkbook !== undefined,
      rowCapNote: total !== undefined && total > DATA_TABLE_EXPORT_MAX_ROWS,
      onGenerate,
      onCancel,
    },
  };
}

async function downloadSelection<Row>(
  { fileName, columns, loadRows, dateRange, writeWorkbook }: UseDataTableExportOptions<Row>,
  selection: DataTableExportSelection,
): Promise<DataTableExportOutcome> {
  const { rows, truncated } = await loadRows(
    dateRange !== undefined && selection.dateRange !== undefined
      ? { dateRange: { columnId: dateRange.columnId, ...selection.dateRange } }
      : {},
  );
  if (rows.length === 0) return "empty";

  if (selection.format === "xlsx" && writeWorkbook !== undefined) {
    const chosen = selectExportColumns(columns, selection.columnIds);
    await writeWorkbook({
      filename: exportFileName(fileName, "xlsx"),
      headers: chosen.map((column) => column.header),
      rows: rows.map((row) => chosen.map((column) => column.value(row))),
    });
  } else {
    downloadCsvFile(exportFileName(fileName, "csv"), buildCsv(columns, rows, { columnIds: selection.columnIds }));
  }

  return truncated ? "truncated" : "downloaded";
}
