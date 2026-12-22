import { useId, useState } from "react";

import { Button } from "../../elements/index.js";
import {
  Dialog,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../overlays/index.js";

import { useDataTableCopy } from "../copy/data-table-copy.js";
import { useDataTableExportEnabled } from "./data-table-export-availability.js";
import { ExportColumnsField, ExportFormatField } from "./export-choice-fields.js";
import { ExportDateRangeField } from "./export-date-range-field.js";
import { ExportNotice } from "./export-notice.js";
import type { DataTableExportDialogProps } from "./export-types.js";
import { useExportGeneration } from "./use-export-generation.js";
import { useExportSelection } from "./use-export-selection.js";

/**
 * The export dialog of a shared data table: Format (CSV, plus Excel when the
 * caller can write one), Columns to Include, and a date range when the table
 * offers one. The rows are the table's own: its current filters and sort.
 *
 * The selection resets each time the dialog opens, and only then: a re-render
 * behind the open dialog keeps what the person picked. A required range
 * starts on the last 30 days and blocks Generate while it is empty; an
 * optional one may stay empty. A selection that matches no row keeps the
 * dialog open with a warning, and a file the row cap cut short downloads and
 * says so.
 */
export function DataTableExportDialog({ open, onCancel, ...form }: DataTableExportDialogProps) {
  const enabled = useDataTableExportEnabled();
  const openings = useOpenings(open);
  if (!enabled) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <ExportForm key={openings} {...form} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * How many times the dialog has opened. Keying the form by it gives every
 * opening a fresh one, even one that starts while the last is fading out.
 */
function useOpenings(open: boolean): number {
  const [state, setState] = useState({ open, openings: 0 });
  if (state.open === open) return state.openings;

  const openings = open ? state.openings + 1 : state.openings;
  setState({ open, openings });
  return openings;
}

function ExportForm({
  columns,
  hiddenColumnIds,
  dateRange,
  offersExcel,
  rowCapNote,
  onGenerate,
}: Omit<DataTableExportDialogProps, "open" | "onCancel">) {
  const t = useDataTableCopy();
  const idPrefix = useId();
  const { notice, running, clearNotice, generate } = useExportGeneration(onGenerate);
  const selection = useExportSelection({ columns, hiddenColumnIds, dateRange, onEdit: clearNotice });
  const writesExcel = offersExcel && selection.format === "xlsx";

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("dataTable.export.title")}</DialogTitle>
        <DialogDescription>{t("dataTable.export.description")}</DialogDescription>
      </DialogHeader>

      {offersExcel ? (
        <ExportFormatField idPrefix={idPrefix} format={selection.format} onFormatChange={selection.setFormat} />
      ) : null}
      <ExportColumnsField
        idPrefix={idPrefix}
        columns={columns}
        checked={selection.checked}
        onToggle={selection.toggleColumn}
        rowCapNote={rowCapNote}
      />
      {dateRange === undefined ? null : (
        <ExportDateRangeField
          idPrefix={idPrefix}
          option={dateRange}
          range={selection.range}
          missing={selection.rangeMissing}
          onRangeChange={selection.setRange}
        />
      )}
      <ExportNotice notice={notice} writesExcel={writesExcel} />

      <DialogFooter>
        <DialogCancel>
          {t(notice === "truncated" ? "dataTable.export.action.close" : "dataTable.export.action.cancel")}
        </DialogCancel>
        <Button
          type="button"
          disabled={running || selection.checked.size === 0 || selection.rangeMissing}
          aria-busy={running || undefined}
          onClick={() => {
            generate(selection.read());
          }}
        >
          {t(writesExcel ? "dataTable.export.action.generateExcel" : "dataTable.export.action.generateCsv")}
        </Button>
      </DialogFooter>
    </>
  );
}
