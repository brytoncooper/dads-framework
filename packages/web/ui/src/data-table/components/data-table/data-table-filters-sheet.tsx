import type { Column, Table } from "@tanstack/react-table";
import { ListFilter, X } from "lucide-react";
import * as React from "react";

import { FormattedInteger } from "../../../copy/index.js";
import { Badge, Button, cn } from "../../../elements/index.js";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "../../../overlays/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { clearClearableColumnFilters, hasClearableColumnFilters } from "../../lib/clearable-column-filters.js";
import type { FilterGroup } from "../../lib/filter-groups.js";
import { DataTableToolbarFilter } from "./data-table-toolbar-filter.js";
import { hasColumnFilterControl, isRendered } from "./data-table-toolbar-layout.js";
import { FilterGroupToggles } from "./filter-group-toggles.js";

/**
 * The Filters button and its sheet. Phones open it from the bottom with every
 * secondary control; a wide toolbar too narrow for its one-line row opens it
 * from the side with the controls that row would have shown.
 */
export function DataTableFiltersSheet<TData>({
  table,
  columns,
  filterGroups,
  phoneFilters,
  resultCount,
  activeFilterCount,
  side,
  children,
}: {
  readonly table: Table<TData>;
  readonly columns: readonly Column<TData>[];
  readonly filterGroups: readonly FilterGroup[];
  readonly phoneFilters: React.ReactNode;
  readonly resultCount: number | undefined;
  readonly activeFilterCount: number;
  readonly side: "bottom" | "right";
  readonly children: React.ReactNode;
}) {
  const t = useDataTableCopy();
  const hasActions = React.Children.count(children) > 0;
  const hasControls =
    hasActions || filterGroups.length > 0 || isRendered(phoneFilters) || hasColumnFilterControl(columns);
  if (!hasControls) return null;

  return (
    <Sheet>
      <FiltersSheetTrigger activeFilterCount={activeFilterCount} />
      <SheetContent
        side={side}
        aria-describedby={undefined}
        className={cn("gap-0", side === "bottom" && "max-h-[85dvh]")}
      >
        <SheetHeader>
          <SheetTitle>{t("dataTable.filter.heading.active")}</SheetTitle>
        </SheetHeader>
        <div
          data-slot="data-table-filters-sheet"
          className="flex min-h-0 flex-col items-start gap-3 overflow-y-auto px-4 pb-1"
        >
          {filterGroups.map((group) => (
            <FilterGroupToggles key={group.id} group={group} />
          ))}
          {phoneFilters}
          <div className="flex w-full flex-wrap items-center gap-2 empty:hidden">
            <DataTableToolbarFilters table={table} columns={columns} />
          </div>
          {hasActions ? <div className="flex w-full min-w-0 flex-wrap items-center gap-2">{children}</div> : null}
        </div>
        <SheetFooter>
          <SheetClose asChild>
            <Button type="button">
              {resultCount === undefined
                ? t("dataTable.action.showResults")
                : t("dataTable.action.showCountResults", {}, resultCount)}
            </Button>
          </SheetClose>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function FiltersSheetTrigger({ activeFilterCount }: { readonly activeFilterCount: number }) {
  const t = useDataTableCopy();
  return (
    <SheetTrigger asChild>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        aria-label={activeFilterCount > 0 ? t("dataTable.action.filtersApplied", {}, activeFilterCount) : undefined}
      >
        <ListFilter aria-hidden="true" />
        {t("dataTable.action.filters")}
        {activeFilterCount > 0 ? (
          <Badge
            variant="secondary"
            className="h-[18.24px] rounded-[3.2px] px-[5.12px] font-mono font-normal text-[10.4px]"
          >
            <FormattedInteger value={activeFilterCount} />
          </Badge>
        ) : null}
      </Button>
    </SheetTrigger>
  );
}

/** The per-column filter controls, and Reset while any clearable one is applied. */
export function DataTableToolbarFilters<TData>({
  table,
  columns,
}: {
  readonly table: Table<TData>;
  readonly columns: readonly Column<TData>[];
}) {
  const t = useDataTableCopy();
  return (
    <>
      {columns.map((column) => (
        <DataTableToolbarFilter key={column.id} column={column} />
      ))}
      {hasClearableColumnFilters(table) && (
        <Button
          type="button"
          aria-label={t("dataTable.action.resetFilters")}
          variant="outline"
          size="sm"
          className="border-input border-dashed"
          onClick={() => {
            clearClearableColumnFilters(table);
          }}
        >
          <X />
          {t("dataTable.action.reset")}
        </Button>
      )}
    </>
  );
}
