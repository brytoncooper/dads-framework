import type { RowData } from "@tanstack/react-table";
import type * as React from "react";

import type { DataTableExportCellValue } from "../export/build-csv.js";
import type { DataTableFilterState, EmptyChoice, FilterOperator, FilterVariant, Option } from "./data-table-types.js";

declare module "@tanstack/react-table" {
  interface TableMeta<TData extends RowData> {
    /**
     * Advanced-filter state, published by `useDataTable` so
     * `DataTableFilterList` and `DataTableFilterMenu` can read and write it
     * through the `table` they already receive.
     */
    dataTableFilterState?: DataTableFilterState<TData>;
    /**
     * When true, filterable columns render their filter popover trigger inside
     * `DataTableColumnHeader` instead of placing filter pills in the desktop
     * toolbar.
     */
    filterInHeader?: boolean;
  }

  interface ColumnMeta<TData extends RowData, TValue> {
    label?: string;
    placeholder?: string;
    variant?: FilterVariant;
    options?: Option[];
    /**
     * `multiSelect` only, in the header filter popover (`filterInHeader`),
     * the phone Filters sheet, and toolbar filters: offer a first, separate
     * "has none" choice with this label, such as
     * `{ label: "Unassigned" }`. Picking it filters on `isEmpty`; it cannot
     * be combined with values, so picking either side clears the other. Set
     * it only on columns whose rows can really have no value.
     */
    emptyChoice?: EmptyChoice;
    range?: [number, number];
    unit?: string;
    icon?: React.ComponentType<React.ComponentProps<"svg">>;
    /** False when the filter is a required list view, not an optional refinement. */
    canClearFilter?: boolean;
    /**
     * `dateRange` only, in the header filter popover: which tab opens by
     * default when no date filter is set yet (`"single"` for single-date
     * workflows, `"window"` for date-window workflows). Defaults to `"window"`.
     */
    dateFilterDefaultMode?: "single" | "window";
    /**
     * Limits the operators this column's filter UI offers. Unset offers every
     * operator its variant supports. When the list's API accepts only some
     * operators for this field, pass the same list here so the UI only offers
     * operators the server will accept.
     */
    operators?: readonly FilterOperator[];
    /** Internal flag stamped by `useDataTable` when `filterInHeader` is enabled. */
    filterInHeader?: boolean;
    /**
     * On a phone card, true puts this column among the few fields shown under
     * the heading; false keeps it in the details. Unset columns fill
     * the summary in table order.
     */
    cardSummary?: boolean;
    /** Use this field as the phone card heading when desktop columns start with a code. */
    cardHeading?: boolean;
    /** Extra classes for this column's body cells (e.g. `max-w-0` so auto-layout tables truncate text instead of widening the column). */
    cellClassName?: string;
    /** Horizontal alignment for header and body cells; `"right"` also enables `tabular-nums`. */
    align?: "left" | "right";
    /**
     * Never truncate this column's values with an ellipsis (e.g., IDs, numbers,
     * weights, statuses, dates). The column holds its `minSize` floor and lets
     * the table scroll horizontally instead of clipping.
     */
    noClip?: boolean;
    /**
     * How wide this column's header and body cells are, in place of its
     * pixel `size`. `"fit"` hugs the widest cell, such as a row's action
     * buttons. `{ fillShare }` takes that share of the width the other
     * columns leave, weighed against the table's other fill columns; pair it
     * with `cellClassName: "max-w-0"` and truncating content so a long value
     * clips instead of widening the table.
     */
    width?: "fit" | { fillShare: number };
    /**
     * This column's export cell, in place of the accessor's raw value read by
     * `exportColumnsFromTable`. Use it when the cell renders something the
     * raw value does not say, such as a unit or a related record's name.
     */
    exportValue?: (row: TData) => DataTableExportCellValue;
    /** False leaves this column out of the export even though it has a value. */
    exportable?: boolean;
  }
}
