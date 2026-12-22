import { Checkbox, FieldLegend, FieldSet, Label, RadioGroup, RadioGroupItem } from "../../forms/index.js";

import { type DataTableCopyKey, useDataTableCopy } from "../copy/data-table-copy.js";
import type { DataTableExportFormat } from "./export-file-name.js";
import type { DataTableExportOption } from "./export-types.js";

const EXPORT_FORMATS: readonly {
  readonly id: DataTableExportFormat;
  readonly label: DataTableCopyKey;
}[] = [
  { id: "csv", label: "dataTable.export.format.csv" },
  { id: "xlsx", label: "dataTable.export.format.excel" },
];

/** CSV or Excel, for a table that can write both. */
export function ExportFormatField({
  idPrefix,
  format,
  onFormatChange,
}: {
  readonly idPrefix: string;
  readonly format: DataTableExportFormat;
  readonly onFormatChange: (format: DataTableExportFormat) => void;
}) {
  const t = useDataTableCopy();
  const helpId = `${idPrefix}-format-help`;

  return (
    <FieldSet className="gap-3" aria-describedby={helpId}>
      <FieldLegend variant="label" className="mb-0">
        {t("dataTable.export.format.legend")}
      </FieldLegend>
      <RadioGroup
        value={format}
        onValueChange={(value) => {
          const next = EXPORT_FORMATS.find((option) => option.id === value);
          if (next !== undefined) onFormatChange(next.id);
        }}
        className="grid-cols-2"
      >
        {EXPORT_FORMATS.map((option) => (
          <div key={option.id} className="flex items-center gap-2">
            <RadioGroupItem id={`${idPrefix}-format-${option.id}`} value={option.id} />
            <Label htmlFor={`${idPrefix}-format-${option.id}`}>{t(option.label)}</Label>
          </div>
        ))}
      </RadioGroup>
      <p id={helpId} className="text-muted-foreground text-sm">
        {t("dataTable.export.format.help")}
      </p>
    </FieldSet>
  );
}

/** Columns to Include: one checkbox per exportable column, in table order. */
export function ExportColumnsField({
  idPrefix,
  columns,
  checked,
  onToggle,
  rowCapNote,
}: {
  readonly idPrefix: string;
  readonly columns: readonly DataTableExportOption[];
  readonly checked: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  readonly rowCapNote: boolean;
}) {
  const t = useDataTableCopy();

  return (
    <FieldSet className="gap-3">
      <FieldLegend variant="label" className="mb-0">
        {t("dataTable.export.columns.legend")}
      </FieldLegend>
      <div className="grid gap-2 sm:grid-cols-2">
        {columns.map((column) => (
          <div key={column.id} className="flex items-center gap-2">
            <Checkbox
              id={`${idPrefix}-column-${column.id}`}
              checked={checked.has(column.id)}
              onCheckedChange={() => {
                onToggle(column.id);
              }}
            />
            <Label htmlFor={`${idPrefix}-column-${column.id}`} className="font-normal">
              {column.label}
            </Label>
          </div>
        ))}
      </div>
      {rowCapNote ? <p className="text-muted-foreground text-sm">{t("dataTable.export.rowCap")}</p> : null}
    </FieldSet>
  );
}
