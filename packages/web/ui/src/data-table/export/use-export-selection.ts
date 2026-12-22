import { useState } from "react";

import type { DateRange } from "../components/ui/date-picker.js";
import { lastThirtyDays, toCalendarDay } from "./export-date-range.js";
import type { DataTableExportFormat } from "./export-file-name.js";
import type { DataTableExportDialogProps, DataTableExportSelection } from "./export-types.js";

/**
 * What the person picked in the export dialog. It starts from the columns the
 * table shows; `onEdit` runs before every change, because the dialog's notice
 * describes the selection that produced it and must not outlive an edit.
 */
export function useExportSelection({
  columns,
  hiddenColumnIds = [],
  dateRange,
  onEdit,
}: Pick<DataTableExportDialogProps, "columns" | "hiddenColumnIds" | "dateRange"> & { readonly onEdit: () => void }) {
  const [format, setFormat] = useState<DataTableExportFormat>("csv");
  const [checked, setChecked] = useState<ReadonlySet<string>>(
    () => new Set(columns.map(({ id }) => id).filter((id) => !hiddenColumnIds.includes(id))),
  );
  const [range, setRange] = useState<DateRange | undefined>(() =>
    dateRange?.required === true ? lastThirtyDays() : undefined,
  );

  const pickedRange = readPickedRange(range);
  const rangeStarted = range?.from !== undefined || range?.to !== undefined;

  return {
    format,
    checked,
    range,
    // A required range needs both days; an optional one may stay empty, but a
    // half-picked one would export more than the person asked for.
    rangeMissing: dateRange !== undefined && pickedRange === undefined && (dateRange.required || rangeStarted),
    setFormat: (next: DataTableExportFormat) => {
      onEdit();
      setFormat(next);
    },
    toggleColumn: (id: string) => {
      onEdit();
      setChecked((current) => toggleId(current, id));
    },
    setRange: (next: DateRange | undefined) => {
      onEdit();
      setRange(next);
    },
    read: (): DataTableExportSelection => ({
      format,
      columnIds: columns.map(({ id }) => id).filter((id) => checked.has(id)),
      ...(dateRange === undefined || pickedRange === undefined ? {} : { dateRange: pickedRange }),
    }),
  };
}

function toggleId(current: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(current);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * The picked days as `YYYY-MM-DD`, or nothing until both ends are picked. A
 * half-picked range states an intent the export cannot carry out, so it never
 * reaches Generate as a wider file.
 */
function readPickedRange(range: DateRange | undefined): DataTableExportSelection["dateRange"] {
  if (range?.from === undefined || range.to === undefined) return undefined;
  return { from: toCalendarDay(range.from), to: toCalendarDay(range.to) };
}
