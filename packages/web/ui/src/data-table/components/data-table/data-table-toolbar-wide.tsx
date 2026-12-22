import type { Column, Table } from "@tanstack/react-table";
import * as React from "react";

import { cn } from "../../../elements/index.js";

import { useCollapsesToFit } from "../../hooks/use-collapses-to-fit.js";
import { hasClearableColumnFilters } from "../../lib/clearable-column-filters.js";
import type { FilterGroup } from "../../lib/filter-groups.js";
import { readReaderHideableColumns } from "../../lib/reader-hidden-columns.js";
import { DataTableColumnsMenu } from "./data-table-columns-menu.js";
import { DataTableFiltersSheet, DataTableToolbarFilters } from "./data-table-filters-sheet.js";
import {
  type DataTableToolbarLayoutProps,
  hasColumnFilterControl,
  isRendered,
  TOOLBAR_CONTROL_SIZING,
} from "./data-table-toolbar-layout.js";
import { useIsInDataTableTopBar, useReportDataTableTopBarContent } from "./data-table-top-bar-context.js";
import { FilterPill } from "./filter-pill.js";

/** The toolbar on a wide screen: one row that folds its filters away when it does not fit. */
export function DataTableWideToolbar<TData>({
  table,
  columns,
  leading,
  search,
  trailing,
  filterGroups,
  resultCount,
  activeFilterCount,
  chips,
  columnsMenu,
  hasAppliedValues,
  className,
  children,
  ...props
}: DataTableToolbarLayoutProps<TData> & {
  readonly columnsMenu: boolean;
  readonly hasAppliedValues: boolean;
}) {
  const row = useWideToolbarRow({
    table,
    columns,
    hasGroupsOrChildren: filterGroups.length > 0 || React.Children.count(children) > 0,
    hasColumnsMenu: columnsMenu && readReaderHideableColumns(table).length > 0,
    hasOtherContent: hasAppliedValues || [search, leading, trailing].some(isRendered),
  });

  return (
    <WideToolbarFrame {...props} isAttached={row.isAttached} className={className}>
      <div
        ref={row.rowRef}
        data-slot="data-table-toolbar-row"
        data-collapsed={row.isCollapsed ? "" : undefined}
        className={cn("w-full", row.lineClassName)}
      >
        <WideToolbarActions className={row.lineClassName} search={search}>
          {row.isCollapsed ? (
            <DataTableFiltersSheet
              table={table}
              columns={row.columns}
              filterGroups={filterGroups}
              phoneFilters={undefined}
              resultCount={resultCount}
              activeFilterCount={activeFilterCount}
              side="right"
            >
              {children}
            </DataTableFiltersSheet>
          ) : null}
          {row.drawsFilterPills ? <FilterPills filterGroups={filterGroups}>{children}</FilterPills> : null}
        </WideToolbarActions>
        <div data-slot="data-table-toolbar-filters" className={cn(row.lineClassName, "gap-2 empty:hidden")}>
          {leading}
          {row.drawsColumnFilters ? <DataTableToolbarFilters table={table} columns={columns} /> : null}
        </div>
        <div
          data-slot="data-table-toolbar-columns"
          className={cn(
            "ml-auto flex shrink-0 items-center gap-2 empty:hidden",
            row.isAttached ? "self-center" : "self-start",
          )}
        >
          {trailing}
          {row.hasColumnsMenu ? <DataTableColumnsMenu table={table} /> : null}
        </div>
      </div>
      {chips}
    </WideToolbarFrame>
  );
}

/** How the row lays out right now, and which of its parts it draws. */
function useWideToolbarRow<TData>({
  table,
  columns,
  hasGroupsOrChildren,
  hasColumnsMenu,
  hasOtherContent,
}: {
  readonly table: Table<TData>;
  readonly columns: readonly Column<TData>[];
  readonly hasGroupsOrChildren: boolean;
  readonly hasColumnsMenu: boolean;
  readonly hasOtherContent: boolean;
}) {
  const isAttached = useIsInDataTableTopBar();
  const filterInHeader = table.options.meta?.filterInHeader === true;
  const toolbarColumns = filterInHeader ? [] : columns;
  // Only a row with something to fold collapses: filter pills, the caller's
  // children, or column filters the toolbar draws itself.
  const canCollapse = hasGroupsOrChildren || hasColumnFilterControl(toolbarColumns);
  const { rowRef, isCollapsed } = useCollapsesToFit(canCollapse);
  const hasReset = !filterInHeader && hasClearableColumnFilters(table);
  useReportDataTableTopBarContent({
    drawsControls: [canCollapse, hasReset, hasColumnsMenu, hasOtherContent].includes(true),
    hasColumnsMenu,
  });

  return {
    rowRef,
    isAttached,
    isCollapsed,
    hasColumnsMenu,
    columns: toolbarColumns,
    drawsFilterPills: hasGroupsOrChildren && !isCollapsed,
    drawsColumnFilters: !filterInHeader && !isCollapsed,
    lineClassName: cn(
      "flex min-w-0 items-center",
      readLineClassName(canCollapse, isCollapsed),
      isAttached ? "gap-1.5" : "gap-2",
    ),
  };
}

function WideToolbarFrame({
  isAttached,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { readonly isAttached: boolean }) {
  return (
    <div
      role="toolbar"
      aria-orientation="horizontal"
      data-attached={isAttached ? "" : undefined}
      className={cn(
        "flex w-full min-w-0 shrink-0 flex-col gap-2",
        !isAttached && "p-1",
        TOOLBAR_CONTROL_SIZING,
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/** The search, then the controls that fold; absent when the toolbar has neither. */
function WideToolbarActions({
  className,
  search,
  children,
}: {
  readonly className: string;
  readonly search: React.ReactNode;
  readonly children: React.ReactNode;
}) {
  if (![search, ...React.Children.toArray(children)].some(isRendered)) return null;
  return (
    <div data-slot="data-table-toolbar-actions" className={className}>
      {search}
      {children}
    </div>
  );
}

function FilterPills({
  filterGroups,
  children,
}: {
  readonly filterGroups: readonly FilterGroup[];
  readonly children: React.ReactNode;
}) {
  return (
    <>
      {filterGroups.map(({ id, ...group }) => (
        <FilterPill key={id} {...group} />
      ))}
      {children}
    </>
  );
}

/**
 * A row that can collapse never wraps. While open it does not shrink either,
 * so its `scrollWidth` is the width its one line needs (`useCollapsesToFit`);
 * once collapsed the search gives up width before anything moves to a new
 * line.
 */
function readLineClassName(canCollapse: boolean, isCollapsed: boolean): string {
  if (!canCollapse) return "flex-wrap";
  return isCollapsed ? "flex-nowrap" : "flex-nowrap [&>*]:shrink-0";
}
