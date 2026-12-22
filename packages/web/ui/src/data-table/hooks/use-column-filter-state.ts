import { type ColumnDef, type ColumnFiltersState, functionalUpdate, type Updater } from "@tanstack/react-table";
import * as React from "react";

import { mergeColumnFilters, toColumnFilters, toUrlFilters } from "../lib/column-filters.js";
import type { DataTableState } from "../lib/data-table-search-params.js";
import type { ExtendedColumnFilter, JoinOperator } from "../lib/data-table-types.js";
import { toEmptyChoiceTableValue } from "../lib/empty-choice.js";

/**
 * The table's filters in the two shapes its controls read: TanStack's own
 * `{ id, value }` column filters for the toolbar and header controls, and the
 * richer filter items (with operators) for the filter menu and list.
 */
export function useColumnFilterState<TData>({
  columns,
  state,
  onStateChange,
}: {
  readonly columns: readonly ColumnDef<TData>[];
  readonly state: DataTableState;
  readonly onStateChange: (next: DataTableState) => void;
}) {
  const { variants, operators, emptyChoiceIds } = React.useMemo(() => readFilterFacts(columns), [columns]);

  const filters = React.useMemo(
    () => toColumnFilters<TData>(state.filters, variants, operators),
    [state.filters, variants, operators],
  );

  const columnFilters = React.useMemo<ColumnFiltersState>(
    () =>
      filters.map((filter) => ({
        id: filter.id,
        value: emptyChoiceIds.has(filter.id) ? toEmptyChoiceTableValue(filter) : filter.value,
      })),
    [filters, emptyChoiceIds],
  );

  const onFiltersChange = React.useCallback(
    (next: ExtendedColumnFilter<TData>[]) => {
      onStateChange({ ...state, filters: toUrlFilters(next, variants, operators) });
    },
    [state, onStateChange, variants, operators],
  );

  const onJoinOperatorChange = React.useCallback(
    (joinOperator: JoinOperator) => {
      onStateChange({ ...state, joinOperator });
    },
    [state, onStateChange],
  );

  const onColumnFiltersChange = React.useCallback(
    (updaterOrValue: Updater<ColumnFiltersState>) => {
      const next = functionalUpdate(updaterOrValue, columnFilters);
      onFiltersChange(mergeColumnFilters(next, filters, variants, operators, emptyChoiceIds));
    },
    [columnFilters, filters, variants, operators, emptyChoiceIds, onFiltersChange],
  );

  return {
    columnFilters,
    onColumnFiltersChange,
    dataTableFilterState: { filters, onFiltersChange, joinOperator: state.joinOperator, onJoinOperatorChange },
  };
}

/**
 * What the filter code needs to know about each column: its variant, the
 * operators it allows (columns that limit none are absent), and whether it is
 * a multi-select that opted into an empty choice (`meta.emptyChoice`). Only
 * the last kind translates between the empty choice and the `isEmpty`
 * operator, so every other column behaves exactly as before.
 */
function readFilterFacts<TData>(columns: readonly ColumnDef<TData>[]) {
  const identified = columns.flatMap(({ id, meta }) => (id ? [{ id, meta }] : []));
  return {
    variants: new Map(identified.map(({ id, meta }) => [id, meta?.variant ?? "text"] as const)),
    operators: new Map(identified.flatMap(({ id, meta }) => (meta?.operators ? [[id, meta.operators] as const] : []))),
    emptyChoiceIds: new Set(
      identified.flatMap(({ id, meta }) => (meta?.variant === "multiSelect" && meta.emptyChoice ? [id] : [])),
    ),
  };
}
