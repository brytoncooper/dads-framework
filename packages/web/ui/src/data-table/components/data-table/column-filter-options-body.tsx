import type { Column } from "@tanstack/react-table";
import { Check } from "lucide-react";
import * as React from "react";

import { cn, Separator } from "../../../elements/index.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "../../../overlays/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { readChosenValues } from "../../lib/chosen-values.js";
import { EMPTY_CHOICE_VALUE, toggleEmptyChoiceSelection } from "../../lib/empty-choice.js";
import { ColumnFilterClearButton } from "./column-filter-clear-button.js";

/**
 * What a select column's filter popover holds: a searchable list of its
 * `meta.options`. A single select applies one and closes; a multi-select stays
 * open and offers the column's empty choice first when it has one.
 */
export function OptionsColumnFilter<TData, TValue>({
  column,
  label,
  multiple,
  onClose,
}: {
  readonly column: Column<TData, TValue>;
  readonly label: string;
  readonly multiple: boolean;
  readonly onClose: () => void;
}) {
  const t = useDataTableCopy();
  const { options = [], emptyChoice } = column.columnDef.meta ?? {};
  const raw = column.getFilterValue();
  const selectedValues = React.useMemo(() => readChosenValues(raw), [raw]);

  function toggleOption(optionValue: string) {
    if (multiple) {
      const values = toggleEmptyChoiceSelection(selectedValues, optionValue);
      column.setFilterValue(values.length === 0 ? undefined : values);
      return;
    }
    column.setFilterValue(selectedValues.includes(optionValue) ? undefined : [optionValue]);
    onClose();
  }

  return (
    <Command>
      <CommandInput placeholder={t("dataTable.filter.searchNamedOptions", { columnLabel: label })} />
      <CommandList className="max-h-60">
        <CommandEmpty>{t("dataTable.state.noOptions")}</CommandEmpty>
        {multiple && emptyChoice !== undefined ? (
          <EmptyChoiceGroup
            label={emptyChoice.label}
            isSelected={selectedValues.includes(EMPTY_CHOICE_VALUE)}
            onSelect={() => {
              toggleOption(EMPTY_CHOICE_VALUE);
            }}
          />
        ) : null}
        <CommandGroup>
          {options.map((option) => (
            <OptionCheckboxItem
              key={option.value}
              label={option.label}
              searchValue={`${option.label} ${option.value}`}
              isSelected={selectedValues.includes(option.value)}
              onSelect={() => {
                toggleOption(option.value);
              }}
            />
          ))}
        </CommandGroup>
      </CommandList>
      {selectedValues.length > 0 ? (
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
    </Command>
  );
}

/** "Unassigned" and the like: rows with no value, never combined with real values. */
function EmptyChoiceGroup({
  label,
  isSelected,
  onSelect,
}: {
  readonly label: string;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
}) {
  const t = useDataTableCopy();
  return (
    <>
      <CommandGroup>
        <OptionCheckboxItem label={label} searchValue={label} isSelected={isSelected} onSelect={onSelect} />
        <p className="px-2 pt-0.5 pb-1.5 text-xs text-muted-foreground">
          {t("dataTable.filter.emptyChoiceAlone", { emptyLabel: label })}
        </p>
      </CommandGroup>
      <CommandSeparator />
    </>
  );
}

/**
 * One option with its checkbox: a white (theme background) box with a visible
 * border that stays legible in dark mode, a touch larger than a default
 * checkbox, with a heavier check mark. Scoped to these popovers so no other
 * checkbox changes.
 */
function OptionCheckboxItem({
  label,
  searchValue,
  isSelected,
  onSelect,
}: {
  readonly label: string;
  readonly searchValue: string;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <CommandItem value={searchValue} onSelect={onSelect}>
      <span
        data-slot="data-table-filter-checkbox"
        data-state={isSelected ? "checked" : "unchecked"}
        className={cn(
          "mr-2 flex size-5 shrink-0 items-center justify-center rounded-sm border-2 bg-background text-foreground",
          isSelected ? "border-foreground" : "border-muted-foreground/70 [&_svg]:invisible",
        )}
      >
        <Check aria-hidden strokeWidth={3.5} className="size-3.5" />
      </span>
      <span className="truncate">{label}</span>
    </CommandItem>
  );
}
