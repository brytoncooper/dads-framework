import type { Column } from "@tanstack/react-table";

import { type LocaleFormatting, resolveReaderTimeZone } from "../../copy/index.js";
import type { DataTableCopyTranslator } from "../copy/data-table-copy.js";
import { readChosenValues } from "./chosen-values.js";
import type { FilterVariant } from "./data-table-types.js";
import { parseDateFilterEndpoint } from "./date-filter-draft.js";
import { EMPTY_CHOICE_VALUE } from "./empty-choice.js";
import type { FilterGroup } from "./filter-groups.js";
import { formatDate, toFilterText } from "./format.js";

type ChipLanguage = {
  readonly formatting: LocaleFormatting;
  readonly t: DataTableCopyTranslator;
};

const CHIP_DATE_TIME_ZONE = resolveReaderTimeZone();

/**
 * A column's applied filter as a chip group: one chip per chosen option, or
 * one naming the date, range, or typed value. Nothing when the column has no
 * filter variant or the value holds nothing to name.
 */
export function describeColumnFilter<TData>(
  column: Column<TData>,
  value: unknown,
  language: ChipLanguage,
): FilterGroup | undefined {
  const variant = column.columnDef.meta?.variant;
  if (variant === undefined) return undefined;
  if (variant === "select" || variant === "multiSelect") return describeChosenOptions(column, value);
  return describeSingleValue(column, readValueText(variant, value, language));
}

function readValueText(
  variant: Exclude<FilterVariant, "select" | "multiSelect">,
  value: unknown,
  language: ChipLanguage,
): string {
  switch (variant) {
    case "date":
    case "dateRange":
      return describeDates(value, language);
    case "boolean":
      return describeBoolean(value, language);
    case "text":
    case "number":
    case "range":
      return toFilterText(value).trim();
  }
}

function describeChosenOptions<TData>(column: Column<TData>, value: unknown): FilterGroup | undefined {
  const { variant, options = [], emptyChoice } = column.columnDef.meta ?? {};
  const selected = readChosenValues(value);
  if (selected.length === 0) return undefined;

  const labels = new Map(options.map((option) => [option.value, option.label]));
  if (emptyChoice !== undefined) labels.set(EMPTY_CHOICE_VALUE, emptyChoice.label);
  return {
    ...readGroupName(column),
    multiple: variant === "multiSelect",
    options: selected.map((chosen) => ({ value: chosen, label: labels.get(chosen) ?? chosen })),
    selected,
    onSelectedChange: (next) => {
      column.setFilterValue(next.length === 0 ? undefined : next);
    },
  };
}

function describeSingleValue<TData>(column: Column<TData>, text: string): FilterGroup | undefined {
  if (text === "") return undefined;
  return {
    ...readGroupName(column),
    multiple: false,
    options: [{ value: text, label: text }],
    selected: [text],
    onSelectedChange: () => {
      column.setFilterValue(undefined);
    },
  };
}

/** Namespaced so a column never shares an id with one of the page's own groups. */
function readGroupName<TData>(column: Column<TData>): Pick<FilterGroup, "id" | "label"> {
  return { id: `col:${column.id}`, label: column.columnDef.meta?.label ?? column.id };
}

function describeBoolean(value: unknown, { t }: ChipLanguage): string {
  const text = toFilterText(value).trim();
  if (text === "") return "";
  return t(text === "true" ? "dataTable.filter.true" : "dataTable.filter.false");
}

function describeDates(value: unknown, { formatting, t }: ChipLanguage): string {
  const ends: readonly unknown[] = Array.isArray(value) ? value : [value];
  const [from = "", to = ""] = ends.map((end) =>
    formatDate(parseDateFilterEndpoint(end), formatting, { timeZone: CHIP_DATE_TIME_ZONE }),
  );
  if (from === "" || to === "" || from === to) return from || to;
  return t("dataTable.filter.dateRange", { from, to });
}
