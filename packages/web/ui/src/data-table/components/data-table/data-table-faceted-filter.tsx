import type { Column } from "@tanstack/react-table";
import { Check, PlusCircle, XCircle } from "lucide-react";
import * as React from "react";

import { FormattedInteger } from "../../../copy/index.js";
import { StatusBadge } from "../../../display/index.js";
import { Badge, Button, cn, Separator } from "../../../elements/index.js";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../../overlays/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { readChosenValues } from "../../lib/chosen-values.js";
import type { EmptyChoice, Option } from "../../lib/data-table-types.js";
import { EMPTY_CHOICE_VALUE, toggleEmptyChoiceSelection } from "../../lib/empty-choice.js";

type DataTableFacetedFilterProps<TData, TValue> = {
  column?: Column<TData, TValue>;
  title?: string;
  options: Option[];
  multiple?: boolean;
  canClear?: boolean;
  /**
   * `multiple` only: offer a first, separate "has none" choice with this
   * label. It and the values are exclusive: picking one drops the other.
   */
  emptyChoice?: EmptyChoice | undefined;
};

export function DataTableFacetedFilter<TData, TValue>({
  column,
  title,
  options,
  multiple,
  canClear = true,
  emptyChoice,
}: DataTableFacetedFilterProps<TData, TValue>) {
  const t = useDataTableCopy();
  const [open, setOpen] = React.useState(false);

  const selectedValues = new Set(readChosenValues(column?.getFilterValue()));
  const clearLabel = title
    ? t("dataTable.action.clearNamedFilter", { columnLabel: title })
    : t("dataTable.action.clearFilter");

  const offeredEmptyChoice = multiple ? emptyChoice : undefined;

  const onItemSelect = (pressed: string) => {
    if (!column) return;

    if (multiple) {
      const filterValues = toggleEmptyChoiceSelection(Array.from(selectedValues), pressed);
      column.setFilterValue(filterValues.length ? filterValues : undefined);
      return;
    }
    if (!selectedValues.has(pressed)) {
      column.setFilterValue([pressed]);
    } else if (canClear) {
      column.setFilterValue(undefined);
    }
    setOpen(false);
  };

  const onReset = React.useCallback(() => {
    column?.setFilterValue(undefined);
  }, [column]);

  return (
    <div className="flex items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="border-input border-dashed font-normal">
            <PlusCircle />
            {title}
            <FacetedFilterSelection
              options={withEmptyChoice(options, offeredEmptyChoice)}
              selectedValues={selectedValues}
              multiple={multiple === true}
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-50 p-0" align="start">
          <Command>
            <CommandInput placeholder={title} />
            <CommandList className="max-h-full">
              <CommandEmpty>{t("dataTable.state.noFilterResults")}</CommandEmpty>
              {offeredEmptyChoice === undefined ? null : (
                <EmptyChoiceItem
                  label={offeredEmptyChoice.label}
                  isSelected={selectedValues.has(EMPTY_CHOICE_VALUE)}
                  onSelect={() => {
                    onItemSelect(EMPTY_CHOICE_VALUE);
                  }}
                />
              )}
              <CommandGroup className="max-h-[300px] scroll-py-1 overflow-y-auto overflow-x-hidden">
                {options.map((option) => {
                  const isSelected = selectedValues.has(option.value);

                  return (
                    <CommandItem
                      key={option.value}
                      onSelect={() => {
                        onItemSelect(option.value);
                      }}
                    >
                      {multiple ? <MultiSelectCheckbox isSelected={isSelected} /> : null}
                      {option.icon && <option.icon />}
                      <FilterOption option={option} />
                      {option.count && (
                        <span className="ml-auto font-mono text-xs">
                          <FormattedInteger value={option.count} />
                        </span>
                      )}
                      {!multiple && isSelected ? (
                        <Check data-slot="data-table-single-select-indicator" className="ml-auto" />
                      ) : null}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
              {canClear && selectedValues.size > 0 && (
                <>
                  <CommandSeparator />
                  <CommandGroup>
                    <CommandItem onSelect={onReset} className="justify-center text-center">
                      {t("dataTable.action.clearFilters")}
                    </CommandItem>
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {canClear && selectedValues.size > 0 && (
        <Button
          type="button"
          aria-label={clearLabel}
          variant="outline"
          size="icon-sm"
          className="border-input border-dashed"
          onClick={onReset}
        >
          <XCircle />
        </Button>
      )}
    </div>
  );
}

/** The empty choice on its own above the options, with a line saying it stands alone. */
function EmptyChoiceItem({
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
        <CommandItem value={label} onSelect={onSelect}>
          <MultiSelectCheckbox isSelected={isSelected} />
          <span className="truncate">{label}</span>
        </CommandItem>
        <p className="px-2 pt-0.5 pb-1.5 text-xs text-muted-foreground">
          {t("dataTable.filter.emptyChoiceAlone", { emptyLabel: label })}
        </p>
      </CommandGroup>
      <CommandSeparator />
    </>
  );
}

function MultiSelectCheckbox({ isSelected }: { readonly isSelected: boolean }) {
  return (
    <div
      data-slot="data-table-multi-select-checkbox"
      className={cn(
        "flex size-4 items-center justify-center rounded-sm border border-primary",
        isSelected ? "bg-primary text-primary-foreground" : "opacity-50 [&_svg]:invisible",
      )}
    >
      <Check />
    </div>
  );
}

function withEmptyChoice(options: Option[], emptyChoice: EmptyChoice | undefined): Option[] {
  if (emptyChoice === undefined) return options;
  return [{ label: emptyChoice.label, value: EMPTY_CHOICE_VALUE }, ...options];
}

function selectedOptions(options: Option[], selectedValues: ReadonlySet<string>) {
  return options
    .filter((option) => selectedValues.has(option.value))
    .map((option) => <SelectedOption key={option.value} option={option} />);
}

function SelectedOption({ option }: { readonly option: Option }) {
  if (option.badgeTone) {
    return <StatusBadge tone={option.badgeTone}>{option.label}</StatusBadge>;
  }
  return (
    <Badge variant="secondary" className="rounded-sm px-1 font-normal">
      {option.label}
    </Badge>
  );
}

function FilterOption({ option }: { readonly option: Option }) {
  if (option.badgeTone) {
    return <StatusBadge tone={option.badgeTone}>{option.label}</StatusBadge>;
  }
  return <span className="truncate">{option.label}</span>;
}

function FacetedFilterSelection({
  options,
  selectedValues,
  multiple,
}: {
  options: Option[];
  selectedValues: ReadonlySet<string>;
  multiple: boolean;
}) {
  const t = useDataTableCopy();
  if (selectedValues.size === 0) return null;

  return (
    <>
      <Separator orientation="vertical" className="mx-0.5 data-[orientation=vertical]:h-4" />
      {multiple ? (
        <>
          <Badge variant="secondary" className="rounded-sm px-1 font-normal lg:hidden">
            {selectedValues.size}
          </Badge>
          <div className="hidden items-center gap-1 lg:flex">
            {selectedValues.size > 2 ? (
              <Badge variant="secondary" className="rounded-sm px-1 font-normal">
                {t("dataTable.filter.selectedCount", {
                  count: selectedValues.size,
                })}
              </Badge>
            ) : (
              selectedOptions(options, selectedValues)
            )}
          </div>
        </>
      ) : (
        selectedOptions(options, selectedValues)
      )}
    </>
  );
}
