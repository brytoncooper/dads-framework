import type { ColumnPinningState, SortingState, Table } from "@tanstack/react-table";

import { countReaderHiddenColumns, showAllColumns } from "./reader-hidden-columns.js";

/**
 * What Reset Layout would undo right now, one step per kind of change the
 * reader made: hidden columns, dragged widths, moved pins, and a sort away
 * from the one the table declares it starts with. Empty when the table already
 * looks the way the page set it up.
 */
export function listLayoutResets<TData>(table: Table<TData>): readonly (() => void)[] {
  const { columnSizing, columnPinning, sorting } = table.getState();
  const { columnPinning: initialPinning, sorting: initialSorting } = table.initialState;
  const resets: (() => void)[] = [];

  if (countReaderHiddenColumns(table) > 0) {
    resets.push(() => {
      showAllColumns(table);
    });
  }
  if (Object.keys(columnSizing).length > 0) {
    resets.push(() => {
      table.resetColumnSizing(true);
    });
  }
  if (describePins(columnPinning) !== describePins(initialPinning)) {
    resets.push(() => {
      table.resetColumnPinning();
    });
  }
  if (initialSorting.length > 0 && describeSort(sorting) !== describeSort(initialSorting)) {
    resets.push(() => {
      table.resetSorting();
    });
  }
  return resets;
}

function describePins({ left = [], right = [] }: ColumnPinningState): string {
  return JSON.stringify([left, right]);
}

function describeSort(sorting: SortingState): string {
  return JSON.stringify(sorting.map(({ id, desc }) => [id, desc]));
}
