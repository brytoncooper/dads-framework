import type * as React from "react";

import { cn } from "../../../elements/index.js";

import { DataTableFiltersSheet } from "./data-table-filters-sheet.js";
import { type DataTableToolbarLayoutProps, isRendered, TOOLBAR_CONTROL_SIZING } from "./data-table-toolbar-layout.js";

/**
 * The toolbar on a phone: the page's primary tabs, the search beside a Filters
 * button that holds every other control, and the applied chips.
 */
export function DataTablePhoneToolbar<TData>({
  table,
  columns,
  leading,
  search,
  trailing,
  filterGroups,
  resultCount,
  activeFilterCount,
  chips,
  phonePrimary,
  phoneFilters,
  className,
  children,
  ...props
}: DataTableToolbarLayoutProps<TData> & {
  readonly phonePrimary: React.ReactNode;
  readonly phoneFilters: React.ReactNode;
}) {
  return (
    <div
      role="toolbar"
      aria-orientation="horizontal"
      className={cn("flex w-full min-w-0 shrink-0 flex-col gap-2 p-1", TOOLBAR_CONTROL_SIZING, className)}
      {...props}
    >
      {[leading, phonePrimary, trailing].some(isRendered) ? (
        <DataTablePrimaryStrip>
          {phonePrimary}
          {leading}
          {trailing}
        </DataTablePrimaryStrip>
      ) : null}
      <div className="flex min-w-0 items-center gap-2 empty:hidden">
        {isRendered(search) ? (
          <div data-slot="data-table-toolbar-search" className="flex min-w-0 flex-1 items-center">
            {search}
          </div>
        ) : null}
        <DataTableFiltersSheet
          table={table}
          columns={columns}
          filterGroups={filterGroups}
          phoneFilters={phoneFilters}
          resultCount={resultCount}
          activeFilterCount={activeFilterCount}
          side="bottom"
        >
          {children}
        </DataTableFiltersSheet>
      </div>
      {chips}
    </div>
  );
}

/**
 * The page's primary tabs on a phone. Each group keeps its buttons on one
 * line and takes a line of its own when two do not fit, so every tab stays in
 * view; a group wider than the screen scrolls by itself. A control that draws
 * nothing at phone width (the export button) can leave the strip empty, and an
 * empty strip is hidden so it adds no gap above the search row.
 */
function DataTablePrimaryStrip({ children }: { readonly children: React.ReactNode }) {
  return (
    <div
      data-slot="data-table-toolbar-primary"
      className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden [&>*]:max-w-full [&>*]:shrink-0 [&>*]:overflow-x-auto [&>*]:[scrollbar-width:none]"
    >
      {children}
    </div>
  );
}
