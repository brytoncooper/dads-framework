import type { Column, Table } from "@tanstack/react-table";

import {
  DEFAULT_LOCALE,
  type ExplicitDateTimeFormatOptions,
  formatDateTime,
  type Locale,
  resolveReaderTimeZone,
  translate,
} from "../../copy/index.js";

import { dataTableCopy } from "../copy/data-table-copy.js";
import { manualSortPlaceholderAccessor } from "../lib/manual-sort-accessor.js";
import type { Option } from "../lib/data-table-types.js";
import type { DataTableExportCellValue, DataTableExportColumn } from "./build-csv.js";

/** How exported dates and yes/no cells read. */
export type DataTableExportFormatting = {
  /** The reader's locale, such as `useLocale()`; English when omitted. */
  readonly locale?: Locale;
  /** The zone date-times are shown in; the reader's browser zone when omitted. */
  readonly timeZone?: string;
};

/** The export's columns and which of them the table hides right now. */
export type DataTableExportColumns<Row> = {
  readonly columns: DataTableExportColumn<Row>[];
  /** Exported columns the reader hid: listed in the dialog, starting unchecked. */
  readonly hiddenColumnIds: string[];
};

/**
 * The export columns a table already describes, in the order the reader sees
 * them (pinned left, then the rest, then pinned right), hidden ones included.
 *
 * A column is skipped when its meta says `exportable: false`, or when it has
 * neither an accessor nor `meta.exportValue` (selection checkboxes, row
 * actions). The header is `meta.label`, else a text `header`, else the id.
 * The value is `meta.exportValue(row)` when set; otherwise the accessor's raw
 * value reads as text: a `meta.options` value as its label, a Date or ISO date
 * as the reader's formatted date, a boolean as Yes or No, a list as its
 * values joined with commas.
 */
export function exportColumnsFromTable<Row>(
  table: Table<Row>,
  formatting: DataTableExportFormatting = {},
): DataTableExportColumns<Row> {
  const cellText = createCellText(formatting);
  const leafColumns = [...table.getLeftLeafColumns(), ...table.getCenterLeafColumns(), ...table.getRightLeafColumns()];

  const columns: DataTableExportColumn<Row>[] = [];
  const hiddenColumnIds: string[] = [];
  for (const column of leafColumns) {
    const value = readExportValue(column, cellText);
    if (value === undefined) continue;
    columns.push({ id: column.id, header: readExportHeader(column), value });
    if (column.getCanHide() && !column.getIsVisible()) {
      hiddenColumnIds.push(column.id);
    }
  }

  return { columns, hiddenColumnIds };
}

type CellText = {
  readonly yes: string;
  readonly no: string;
  readonly date: (value: Date | string) => string;
  readonly dateTime: (value: Date | string) => string;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const DAY_OPTIONS = {
  year: "numeric",
  month: "short",
  day: "numeric",
} as const satisfies Omit<ExplicitDateTimeFormatOptions, "timeZone">;

const TIME_OPTIONS = {
  ...DAY_OPTIONS,
  hour: "numeric",
  minute: "2-digit",
} as const satisfies Omit<ExplicitDateTimeFormatOptions, "timeZone">;

function createCellText(formatting: DataTableExportFormatting): CellText {
  const locale = formatting.locale ?? DEFAULT_LOCALE;
  const timeZone = formatting.timeZone ?? resolveReaderTimeZone();
  const format = (value: Date | string, options: ExplicitDateTimeFormatOptions): string => {
    try {
      return formatDateTime(value, locale, options);
    } catch {
      // An unreadable date is a missing value, not a broken export.
      return "";
    }
  };

  return {
    yes: translate(dataTableCopy, locale, "dataTable.export.value.yes"),
    no: translate(dataTableCopy, locale, "dataTable.export.value.no"),
    // A date-only value names a calendar day, so it reads the same anywhere.
    date: (value) => format(value, { ...DAY_OPTIONS, timeZone: "UTC" }),
    dateTime: (value) => format(value, { ...TIME_OPTIONS, timeZone }),
  };
}

function readExportHeader<Row>(column: Column<Row>): string {
  const label = column.columnDef.meta?.label;
  if (label !== undefined && label !== "") return label;
  const { header } = column.columnDef;
  return typeof header === "string" && header !== "" ? header : column.id;
}

function readExportValue<Row>(
  column: Column<Row>,
  cellText: CellText,
): ((row: Row) => DataTableExportCellValue) | undefined {
  const meta = column.columnDef.meta;
  if (meta?.exportable === false) return undefined;
  if (meta?.exportValue !== undefined) return meta.exportValue;

  const { accessorFn } = column;
  if (accessorFn === undefined || accessorFn === manualSortPlaceholderAccessor) {
    return undefined;
  }
  const options = meta?.options ?? [];
  // An export row has no table position, and no shared accessor reads one.
  return (row) => toCellValue(accessorFn(row, 0), options, cellText);
}

function toCellValue(value: unknown, options: readonly Option[], cellText: CellText): DataTableExportCellValue {
  if (typeof value === "string") return toCellText(value, options, cellText);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    return optionLabel(String(value), options) ?? value;
  }
  if (typeof value === "boolean") return value ? cellText.yes : cellText.no;
  if (value instanceof Date) return cellText.dateTime(value);
  if (isList(value)) {
    return value
      .map((item) => toCellValue(item, options, cellText))
      .filter((item) => item !== undefined && item !== null && item !== "")
      .join(", ");
  }
  return undefined;
}

function toCellText(value: string, options: readonly Option[], cellText: CellText): string {
  const label = optionLabel(value, options);
  if (label !== undefined) return label;
  if (DATE_ONLY.test(value)) return cellText.date(value);
  if (DATE_TIME.test(value) && !Number.isNaN(Date.parse(value))) {
    return cellText.dateTime(value);
  }
  return value;
}

function optionLabel(value: string, options: readonly Option[]): string | undefined {
  return options.find((option) => option.value === value)?.label;
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}
