import type { Column, ColumnSizingState, Table } from "@tanstack/react-table";

import { dataTableConfig } from "../config/data-table.js";
import type { DataTableCopyKey } from "../copy/data-table-copy.js";
import type { DataTableFilterState, ExtendedColumnFilter, FilterOperator, FilterVariant } from "./data-table-types.js";

/**
 * The advanced-filter state `useDataTable` published on the table.
 *
 * `DataTableFilterList` and `DataTableFilterMenu` are useless without it, so
 * a table built by hand fails loudly here rather than rendering controls that
 * silently do nothing.
 */
export function readDataTableFilterState<TData>(table: Table<TData>): DataTableFilterState<TData> {
  const filterState = table.options.meta?.dataTableFilterState;
  if (!filterState) {
    throw new Error(
      "Advanced filtering needs a table built with useDataTable() — it is what publishes meta.dataTableFilterState.",
    );
  }
  return filterState;
}

/**
 * Inline geometry for a header or body cell of a pinned column: sticky and
 * offset past the columns pinned before it.
 *
 * The opaque surface and stacking come from the display kit's `data-pinned`
 * cell styles and the overflow-only edge divider from the table frame's
 * `data-pinned-edge` styles (pair this with {@link readPinnedAttribute} and
 * {@link readPinnedEdgeAttribute}), not an inline background: an inline
 * background would paint over the row's hover and selected wash.
 */
export function getColumnPinningStyle<TData>({
  column,
  pinnedOffsets,
}: {
  column: Column<TData>;
  pinnedOffsets?: ReadonlyMap<string, number>;
}): React.CSSProperties {
  const isPinned = column.getIsPinned();
  const measured = pinnedOffsets?.get(column.id);

  return {
    left: isPinned === "left" ? `${measured ?? column.getStart("left")}px` : undefined,
    right: isPinned === "right" ? `${measured ?? column.getAfter("right")}px` : undefined,
    position: isPinned ? "sticky" : undefined,
  };
}

/**
 * The inline width of a column's header and body cells. A width the reader
 * dragged the column to (`columnSizing`) always wins. Otherwise a column keeps
 * its pixel `size` unless its `meta.width` says otherwise: `"fit"` asks for
 * 1px, which an auto-layout table grows to the column's widest cell, and a
 * `{ fillShare }` column gets its share of 100% among the visible fill
 * columns the reader has not sized, so together they take whatever width
 * the other columns leave.
 */
export function readColumnWidth<TData>(
  column: Column<TData>,
  visibleColumns: readonly Column<TData>[],
  columnSizing: ColumnSizingState = {},
): number | string {
  if (columnSizing[column.id] !== undefined) return column.getSize();
  const width = column.columnDef.meta?.width;
  if (width === undefined) return column.getSize();
  if (width === "fit") return 1;
  const totalFillShare = visibleColumns.reduce(
    (total, visibleColumn) => total + readUnsizedFillShare(visibleColumn, columnSizing),
    0,
  );
  return `${(width.fillShare / totalFillShare) * 100}%`;
}

/**
 * The inline width style of a column's header and body cells.
 *
 * - Every column enforces its declared `minSize` floor so narrow viewports
 *   scroll horizontally instead of crushing IDs and numbers into ellipses.
 * - Columns marked `meta.noClip` (IDs, numbers, weights, statuses, dates)
 *   never clip with `text-overflow: ellipsis`.
 * - A column the reader explicitly dragged holds that width (at least its
 *   `minSize`); clippable text columns truncate only when dragged narrower
 *   than their content.
 */
export function readColumnWidthStyle<TData>(column: Column<TData>, table: Table<TData>): React.CSSProperties {
  const { columnSizing } = table.getState();
  const { meta, minSize } = column.columnDef;
  const width = readColumnWidth(column, table.getVisibleLeafColumns(), columnSizing);
  if (meta?.width === "fit") return { width };
  if (columnSizing[column.id] === undefined) {
    return minSize === undefined ? { width } : { width, minWidth: minSize };
  }
  const draggedWidth = Math.max(column.getSize(), minSize ?? 0);
  if (meta?.noClip === true) return { width: draggedWidth, minWidth: draggedWidth };
  return {
    width: draggedWidth,
    minWidth: draggedWidth,
    maxWidth: draggedWidth,
    overflow: "hidden",
    textOverflow: "ellipsis",
  };
}

function readUnsizedFillShare<TData>(column: Column<TData>, columnSizing: ColumnSizingState): number {
  if (columnSizing[column.id] !== undefined) return 0;
  const width = column.columnDef.meta?.width;
  return width === undefined || width === "fit" ? 0 : width.fillShare;
}

/** The `data-pinned` value that gives a pinned cell its opaque surface, or undefined. */
export function readPinnedAttribute<TData>(column: Column<TData>): "left" | "right" | undefined {
  const isPinned = column.getIsPinned();
  return isPinned === false ? undefined : isPinned;
}

/**
 * Marks the last left-pinned or first right-pinned column, the one whose edge
 * carries a divider while more columns lie past it.
 */
export function readPinnedEdgeAttribute<TData>(column: Column<TData>): "left" | "right" | undefined {
  const isPinned = column.getIsPinned();
  if (isPinned === "left" && column.getIsLastColumn("left")) return "left";
  if (isPinned === "right" && column.getIsFirstColumn("right")) return "right";
  return undefined;
}

/**
 * The operators a filter UI offers for a variant. `allowed` (a column's
 * `meta.operators`) narrows that list, keeping the variant's own order; leave
 * it out to offer every operator the variant supports.
 */
export function getFilterOperators(filterVariant: FilterVariant, allowed?: readonly FilterOperator[]) {
  const operatorMap: Record<FilterVariant, readonly { labelKey: DataTableCopyKey; value: FilterOperator }[]> = {
    text: dataTableConfig.textOperators,
    number: dataTableConfig.numericOperators,
    range: dataTableConfig.numericOperators,
    date: dataTableConfig.dateOperators,
    dateRange: dataTableConfig.dateOperators,
    boolean: dataTableConfig.booleanOperators,
    select: dataTableConfig.selectOperators,
    multiSelect: dataTableConfig.multiSelectOperators,
  };

  const operators = operatorMap[filterVariant];
  if (allowed === undefined) return operators;

  return operators.filter((operator) => allowed.includes(operator.value));
}

export function getDefaultFilterOperator(filterVariant: FilterVariant, allowed?: readonly FilterOperator[]) {
  const operators = getFilterOperators(filterVariant, allowed);
  // When no listed operator fits, keep the variant's own default (`inArray`
  // for a multi-select) rather than `eq`, so a list value is never paired with
  // a single-value operator; the server then refuses it with its clear message.
  const variantDefault = getFilterOperators(filterVariant)[0]?.value ?? (filterVariant === "text" ? "iLike" : "eq");

  return operators[0]?.value ?? variantDefault;
}

export function getValidFilters<TData>(filters: ExtendedColumnFilter<TData>[]): ExtendedColumnFilter<TData>[] {
  return filters.filter(
    (filter) =>
      filter.operator === "isEmpty" ||
      filter.operator === "isNotEmpty" ||
      (Array.isArray(filter.value) ? filter.value.length > 0 : filter.value !== ""),
  );
}
