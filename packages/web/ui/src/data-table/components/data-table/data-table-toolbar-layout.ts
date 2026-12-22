import type { Column, Table } from "@tanstack/react-table";
import type * as React from "react";

import type { FilterGroup } from "../../lib/filter-groups.js";

/** What `DataTableToolbar` hands whichever layout the screen gets. */
export type DataTableToolbarLayoutProps<TData> = React.ComponentProps<"div"> & {
  readonly table: Table<TData>;
  readonly columns: readonly Column<TData>[];
  readonly leading?: React.ReactNode;
  readonly search?: React.ReactNode;
  readonly trailing?: React.ReactNode;
  readonly filterGroups: readonly FilterGroup[];
  readonly resultCount?: number;
  /** What the Filters button's badge counts. */
  readonly activeFilterCount: number;
  /** The applied filter chips under the row; draws nothing while none apply. */
  readonly chips: React.ReactNode;
};

/** Gives every control in the toolbar one height and one border, whichever component draws it. */
export const TOOLBAR_CONTROL_SIZING =
  "[&_[data-slot=button]]:h-8 [&_[data-slot=button][data-variant=outline]]:border-input [&_[data-slot=popover-trigger]]:h-8 [&_[data-slot=popover-trigger]]:border-input [&_[data-slot=select-trigger]]:h-8 [&_[data-slot=select-trigger]]:border-input";

export function isRendered(node: React.ReactNode): boolean {
  return node !== undefined && node !== null && typeof node !== "boolean";
}

/** Whether the toolbar draws a control for any of these columns. */
export function hasColumnFilterControl<TData>(columns: readonly Column<TData>[]): boolean {
  return columns.some((column) => column.columnDef.meta?.variant !== undefined);
}
