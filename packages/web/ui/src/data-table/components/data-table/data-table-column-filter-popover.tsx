import type { Column } from "@tanstack/react-table";
import { ListFilter } from "lucide-react";

import { cn } from "../../../elements/index.js";
import { Popover, PopoverContent, PopoverTrigger } from "../../../overlays/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import type { FilterVariant } from "../../lib/data-table-types.js";
import { OptionsColumnFilter } from "./column-filter-options-body.js";
import { BooleanColumnFilter, DateColumnFilter, TypedColumnFilter } from "./column-filter-value-bodies.js";
import { DateRangeFilterPopoverBody } from "./data-table-date-range-popover-body.js";
import { useColumnFilterPopoverOpen } from "./data-table-filter-popover-state.js";

/**
 * The filter button beside a column's header, and the popover it opens. What
 * the popover holds follows the column's `meta.variant`; a column with none
 * draws nothing.
 */
export function DataTableColumnFilterPopover<TData, TValue>({
  column,
  label,
}: {
  readonly column: Column<TData, TValue>;
  readonly label: string;
}) {
  const t = useDataTableCopy();
  const { open, setOpen, anotherColumnIsOpen } = useColumnFilterPopoverOpen(column.id);
  const variant = column.columnDef.meta?.variant;
  const isFiltered = column.getIsFiltered();

  if (variant === undefined) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("dataTable.filter.namedValue", { columnLabel: label })}
          data-filtered={isFiltered ? "true" : undefined}
          className={cn(
            "inline-flex size-6 shrink-0 items-center justify-center rounded-sm transition-colors motion-reduce:transition-none hover:bg-accent focus:outline-none focus:ring-1 focus:ring-ring",
            isFiltered
              ? "bg-primary/10 text-primary hover:bg-primary/20"
              : "text-muted-foreground/70 hover:text-foreground",
          )}
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          <ListFilter aria-hidden className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={column.columnDef.meta?.align === "right" ? "end" : "start"}
        className={cn("p-0", variant === "date" || variant === "dateRange" ? "w-auto" : "w-60")}
        onClick={(event) => {
          event.stopPropagation();
        }}
        onCloseAutoFocus={(event) => {
          // Closing because another column's popover opened: returning focus
          // to this trigger would count as an outside focus for that popover
          // and dismiss it, so the switch would take a second click.
          if (anotherColumnIsOpen) event.preventDefault();
        }}
      >
        <ColumnFilterBody
          variant={variant}
          column={column}
          label={label}
          onClose={() => {
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function ColumnFilterBody<TData, TValue>({
  variant,
  column,
  label,
  onClose,
}: {
  readonly variant: FilterVariant;
  readonly column: Column<TData, TValue>;
  readonly label: string;
  readonly onClose: () => void;
}) {
  switch (variant) {
    case "text":
      return <TypedColumnFilter column={column} label={label} kind="text" />;
    case "number":
    case "range":
      return <TypedColumnFilter column={column} label={label} kind="number" />;
    case "select":
      return <OptionsColumnFilter column={column} label={label} multiple={false} onClose={onClose} />;
    case "multiSelect":
      return <OptionsColumnFilter column={column} label={label} multiple onClose={onClose} />;
    case "date":
      return <DateColumnFilter column={column} label={label} onClose={onClose} />;
    case "dateRange":
      return <DateRangeFilterPopoverBody column={column} label={label} onClose={onClose} />;
    case "boolean":
      return <BooleanColumnFilter column={column} onClose={onClose} />;
  }
}
