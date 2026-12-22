import type { Column, Table } from "@tanstack/react-table";
import * as React from "react";

import { useHeaderFilterChipGroups } from "../../hooks/use-header-filter-chip-groups.js";
import { useIsPhoneWidth } from "../../hooks/use-is-phone-width.js";
import { clearClearableColumnFilters, countClearableColumnFilters } from "../../lib/clearable-column-filters.js";
import { countAppliedFilterValues, type FilterGroup } from "../../lib/filter-groups.js";
import { AppliedFilterChips } from "./applied-filter-chips.js";
import { DataTablePhoneToolbar } from "./data-table-toolbar-phone.js";
import { DataTableWideToolbar } from "./data-table-toolbar-wide.js";

type DataTableToolbarProps<TData> = React.ComponentProps<"div"> & {
  table: Table<TData>;
  /**
   * Primary view controls, such as status tabs. On phones they join the
   * scrollable primary strip that stays in view above the list.
   */
  leading?: React.ReactNode;
  /**
   * The list's text search. On wide screens it leads the actions, exactly
   * where a first child would sit; on phones it stays in view beside the
   * Filters button. Without it, a phone finds the caller's children, search
   * included, behind that button.
   */
  search?: React.ReactNode;
  /**
   * The list's secondary axes (Type, Direction). Wide screens show one
   * `FilterPill` each after the search; phones lay them flat as toggle chips
   * in the Filters sheet. Applied values show as removable chips under the
   * toolbar at every width.
   */
  filterGroups?: readonly FilterGroup[];
  /**
   * Groups whose control the caller renders itself, such as a location
   * picker passed as `children`. The toolbar adds no pill for them: it only
   * shows their applied values as removable chips, and counts them for the
   * phone Filters badge.
   */
  chipGroups?: readonly FilterGroup[];
  /**
   * Clears every filter group in one write, for the chips' Clear All. Without
   * it each group is cleared through its own `onSelectedChange`.
   */
  onClearAllFilters?: () => void;
  /**
   * Set when `onClearAllFilters` also clears the column-header filters, such as
   * a page whose header filters live in the URL and are dropped by the same
   * write. Clear All then calls only that handler: a second write from the
   * table would act on a stale URL and restore what the first one cleared.
   * Without it, Clear All also clears the clearable column filters.
   */
  clearAllHandlesHeaderFilters?: boolean;
  /**
   * How many rows the current narrowing matches, for the phone sheet's
   * "Show 12 Results" button. Without it the button reads "Show Results".
   */
  resultCount?: number;
  /**
   * How many secondary narrowings are set behind the phone Filters button,
   * shown as its badge. Count only what the sheet holds: not the search, not
   * the primary controls. Defaults to the clearable column filters plus the
   * applied filter-group values.
   */
  activeFilterCount?: number;
  /**
   * Primary controls the page shows outside the toolbar on wide screens, such
   * as direction or heading tabs. On phones they join the primary strip, and
   * the page stops rendering them itself (see `useIsPhoneWidth`).
   */
  phonePrimary?: React.ReactNode;
  /**
   * Secondary controls the page shows outside the toolbar on wide screens,
   * such as a date range. On phones they open in the Filters sheet, and the
   * page stops rendering them itself (see `useIsPhoneWidth`).
   */
  phoneFilters?: React.ReactNode;
  /**
   * A view control, such as an Active/Archived `FilterPill`, kept on the
   * toolbar row at the right edge, immediately before the Columns menu. On
   * phones, which drop the Columns menu, it joins the primary strip so it
   * stays in view.
   */
  trailing?: React.ReactNode;
  /**
   * Draws the Columns menu at the right edge on wide screens. On by default;
   * a table that offers column choices elsewhere (such as a band inside the
   * table frame) turns it off so the reader meets one Columns control.
   */
  columnsMenu?: boolean;
};

/**
 * The basic DataTable toolbar. On wide screens one row: the search, a
 * `FilterPill` per filter group, the caller's children (such as a "+ Filter"
 * menu), `leading` controls with the per-column filters and Reset, and at the
 * right edge the `trailing` control followed by the Columns menu. Applied
 * filter values, those of column-header filters included, sit as chips under
 * it.
 *
 * When that row would not fit the toolbar's own width (a narrow window, or a
 * table in a narrow column), it never wraps: the filter pills, children, and
 * column filters fold into the same Filters button and sheet a phone uses
 * (opening from the side), leaving the search, Filters, `leading`, `trailing`
 * and Columns on one line. It opens out again once the full row fits.
 *
 * Passed as the `children` of a `DataTable`, on wide screens it is the table's
 * top bar: it renders inside the table frame above the column headers
 * (`data-attached`), the frame's band supplies the padding, and spacing
 * tightens. Rendered on its own it keeps its own padding.
 *
 * On phones the search stays in view beside one Filters button whose bottom
 * sheet holds every secondary control: the filter groups as toggle chips,
 * column filters, the caller's children, and `phoneFilters`; it closes on
 * "Show Results". The applied chips scroll in one row under it. A primary
 * strip (`leading` and `phonePrimary`) scrolls sideways above for pages that
 * still keep tabs in the toolbar; list pages put their view tabs above the
 * toolbar instead (`ListViewTabs`). The Columns menu is dropped there, since
 * phone cards hide nothing; `trailing` joins the primary strip there.
 */
export function DataTableToolbar<TData>({
  table,
  filterGroups = NO_FILTER_GROUPS,
  chipGroups = NO_FILTER_GROUPS,
  onClearAllFilters,
  clearAllHandlesHeaderFilters = false,
  activeFilterCount,
  phonePrimary,
  phoneFilters,
  columnsMenu = true,
  ...layout
}: DataTableToolbarProps<TData>) {
  const isPhoneWidth = useIsPhoneWidth();
  const columns = readFilterableColumns(table);
  const pageGroups = [...filterGroups, ...chipGroups];
  const headerGroups = useHeaderFilterChipGroups(table, columns);
  const appliedGroups = [...pageGroups, ...headerGroups];

  const clearAll = () => {
    if (onClearAllFilters === undefined) clearEachGroup(pageGroups);
    else onClearAllFilters();
    if (headerGroups.length > 0 && !(clearAllHandlesHeaderFilters && onClearAllFilters)) {
      clearClearableColumnFilters(table);
    }
  };

  const shared = {
    ...layout,
    table,
    columns,
    filterGroups,
    chips: <AppliedFilterChips groups={appliedGroups} onClearAll={clearAll} />,
    activeFilterCount: activeFilterCount ?? countClearableColumnFilters(table) + countAppliedFilterValues(pageGroups),
  };
  return isPhoneWidth ? (
    <DataTablePhoneToolbar {...shared} phonePrimary={phonePrimary} phoneFilters={phoneFilters} />
  ) : (
    <DataTableWideToolbar
      {...shared}
      columnsMenu={columnsMenu}
      hasAppliedValues={countAppliedFilterValues(appliedGroups) > 0}
    />
  );
}

const NO_FILTER_GROUPS: readonly FilterGroup[] = [];

/**
 * Read on every render rather than remembered per table: a filter whose
 * choices load after the first render turns its column filterable then, and
 * its control and applied chip must follow.
 */
function readFilterableColumns<TData>(table: Table<TData>): readonly Column<TData>[] {
  return table
    .getAllColumns()
    .filter((column) => column.getCanFilter() || column.columnDef.enableColumnFilter === true);
}

function clearEachGroup(groups: readonly FilterGroup[]): void {
  for (const group of groups) {
    if (group.selected.length > 0) group.onSelectedChange([]);
  }
}
