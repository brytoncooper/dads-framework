import { resolveReaderTimeZone, useLocaleFormatting } from "../../copy/index.js";
import { FieldLegend, FieldSet } from "../../forms/index.js";

import { type DateRange, DateRangePicker } from "../components/ui/date-picker.js";
import { QuietButton } from "../components/ui/quiet-button.js";
import { useDataTableCopy } from "../copy/data-table-copy.js";
import { formatDate } from "../lib/format.js";
import type { DataTableExportDateRangeOption } from "./export-types.js";

const READER_TIME_ZONE = resolveReaderTimeZone();

/** The days to export, on the one date column the table offers. */
export function ExportDateRangeField({
  idPrefix,
  option,
  range,
  missing,
  onRangeChange,
}: {
  readonly idPrefix: string;
  readonly option: DataTableExportDateRangeOption;
  readonly range: DateRange | undefined;
  /** True while Generate waits for the range's first and last day. */
  readonly missing: boolean;
  readonly onRangeChange: (range: DateRange | undefined) => void;
}) {
  const t = useDataTableCopy();
  const helpId = `${idPrefix}-range-help`;

  return (
    <FieldSet className="gap-3" aria-describedby={helpId}>
      <FieldLegend variant="label" className="mb-0">
        {option.label}
      </FieldLegend>
      <p id={helpId} className="text-muted-foreground text-sm">
        {t(option.required ? "dataTable.export.dateRange.requiredHelp" : "dataTable.export.dateRange.optionalHelp")}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PickedRangeText range={range} />
        {range === undefined ? null : (
          <QuietButton
            type="button"
            size="sm"
            onClick={() => {
              onRangeChange(undefined);
            }}
          >
            {t("dataTable.export.action.clearDates")}
          </QuietButton>
        )}
      </div>
      <DateRangePicker aria-label={option.label} selected={range} onSelect={onRangeChange} />
      {missing ? (
        <p className="text-destructive text-sm" role="alert">
          {t("dataTable.export.dateRange.missing")}
        </p>
      ) : null}
    </FieldSet>
  );
}

function PickedRangeText({ range }: { readonly range: DateRange | undefined }) {
  const t = useDataTableCopy();
  const formatting = useLocaleFormatting();
  const text =
    range?.from === undefined || range.to === undefined
      ? t("dataTable.export.dateRange.none")
      : t("dataTable.filter.dateRange", {
          from: formatDate(range.from, formatting, { timeZone: READER_TIME_ZONE }),
          to: formatDate(range.to, formatting, { timeZone: READER_TIME_ZONE }),
        });
  return <span className="font-medium text-sm">{text}</span>;
}
