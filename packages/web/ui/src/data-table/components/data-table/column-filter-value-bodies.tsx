import type { Column } from "@tanstack/react-table";
import * as React from "react";

import { Button, Separator } from "../../../elements/index.js";
import { Input } from "../../../forms/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { useDebouncedCallback } from "../../hooks/use-debounced-callback.js";
import { parseDateFilterEndpoint, toStartOfDay } from "../../lib/date-filter-draft.js";
import { toFilterText } from "../../lib/format.js";
import { DatePicker } from "../ui/date-picker.js";
import { ColumnFilterClearButton } from "./column-filter-clear-button.js";

/** How long typing rests before a typed column filter applies. */
const DEBOUNCE_MS = 250;

/** What a text or number column's filter popover holds: one field that applies as the reader types. */
export function TypedColumnFilter<TData, TValue>({
  column,
  label,
  kind,
}: {
  readonly column: Column<TData, TValue>;
  readonly label: string;
  readonly kind: "text" | "number";
}) {
  const t = useDataTableCopy();
  const externalValue = toFilterText(column.getFilterValue());
  const [draft, setDraft] = React.useState(externalValue);

  React.useEffect(() => {
    setDraft(externalValue);
  }, [externalValue]);

  const commit = useDebouncedCallback((next: string) => {
    const trimmed = next.trim();
    column.setFilterValue(trimmed === "" ? undefined : trimmed);
  }, DEBOUNCE_MS);

  const placeholder =
    kind === "text" ? t("dataTable.filter.searchNamed", { columnLabel: label }) : t("dataTable.filter.enterValue");

  return (
    <div className="flex flex-col gap-2 p-3">
      <Input
        autoFocus
        {...(kind === "number" ? { type: "number", inputMode: "decimal" } : {})}
        value={draft}
        placeholder={column.columnDef.meta?.placeholder ?? placeholder}
        aria-label={t("dataTable.filter.namedValue", { columnLabel: label })}
        className="h-8"
        onChange={(event) => {
          setDraft(event.target.value);
          commit(event.target.value);
        }}
      />
      {column.getIsFiltered() ? (
        <ColumnFilterClearButton
          label={label}
          onClear={() => {
            setDraft("");
            column.setFilterValue(undefined);
          }}
        />
      ) : null}
    </div>
  );
}

/** What a single-date column's filter popover holds: a calendar whose first press applies. */
export function DateColumnFilter<TData, TValue>({
  column,
  label,
  onClose,
}: {
  readonly column: Column<TData, TValue>;
  readonly label: string;
  readonly onClose: () => void;
}) {
  const raw = column.getFilterValue();
  const selected = React.useMemo(() => {
    const first: unknown = Array.isArray(raw) ? raw[0] : raw;
    return parseDateFilterEndpoint(first);
  }, [raw]);

  return (
    <div className="flex flex-col">
      <DatePicker
        autoFocus
        label={label}
        selected={selected}
        onSelect={(date) => {
          column.setFilterValue(date === undefined ? undefined : String(toStartOfDay(date).getTime()));
          onClose();
        }}
      />
      {column.getIsFiltered() ? (
        <>
          <Separator />
          <div className="p-1.5">
            <ColumnFilterClearButton
              label={label}
              onClear={() => {
                column.setFilterValue(undefined);
              }}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

const BOOLEAN_CHOICES = [
  { value: "true", labelKey: "dataTable.filter.true" },
  { value: "false", labelKey: "dataTable.filter.false" },
] as const;

/** What a yes/no column's filter popover holds: two buttons, the chosen one filled. */
export function BooleanColumnFilter<TData, TValue>({
  column,
  onClose,
}: {
  readonly column: Column<TData, TValue>;
  readonly onClose: () => void;
}) {
  const t = useDataTableCopy();
  const current = toFilterText(column.getFilterValue());

  return (
    <div className="flex flex-col gap-1 p-2">
      {BOOLEAN_CHOICES.map(({ value, labelKey }) => (
        <Button
          key={value}
          type="button"
          variant={current === value ? "secondary" : "outline"}
          size="sm"
          className="justify-start"
          aria-pressed={current === value}
          onClick={() => {
            column.setFilterValue(current === value ? undefined : value);
            onClose();
          }}
        >
          {t(labelKey)}
        </Button>
      ))}
    </div>
  );
}
