import {
  type ColumnDef,
  functionalUpdate,
  getCoreRowModel,
  getFacetedMinMaxValues,
  getFacetedRowModel,
  getFacetedUniqueValues,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
  type TableOptions,
  type TableState,
  type Updater,
  useReactTable,
} from "@tanstack/react-table";
import * as React from "react";

import { useDataTableConfig } from "../config/data-table-config-provider.js";
import { type DataTableState, defaultDataTableState } from "../lib/data-table-search-params.js";
import type { ExtendedColumnSort } from "../lib/data-table-types.js";
import { parseSortingState } from "../lib/parsers.js";
import { prepareColumns } from "../lib/prepare-columns.js";
import { useColumnFilterState } from "./use-column-filter-state.js";
import { useReaderColumnLayout } from "./use-reader-column-layout.js";

type DataTableInitialState<TData> = Omit<Partial<TableState>, "sorting"> & {
  sorting?: ExtendedColumnSort<TData>[];
};

type UseDataTableProps<TData> = Omit<
  TableOptions<TData>,
  | "state"
  | "pageCount"
  | "getCoreRowModel"
  | "manualFiltering"
  | "manualPagination"
  | "manualSorting"
  // `onStateChange` here means "the shareable state changed", not TanStack's
  // whole-`TableState` updater. Leaving TanStack's in the intersection would
  // demand a callback that satisfied both signatures at once, which nothing
  // can — including the pairing `useDataTableSearchParams` exists to produce.
  | "onStateChange"
> &
  Required<Pick<TableOptions<TData>, "pageCount">> & {
    initialState?: DataTableInitialState<TData>;
    /**
     * Page, page size, sorting and filters, controlled from outside — pair it
     * with `onStateChange`. `useDataTableSearchParams` produces both from a
     * route's URL search params; omit both and the table keeps the state in
     * local React state instead (fully functional, just not shareable).
     */
    state?: DataTableState;
    onStateChange?: (next: DataTableState) => void;
    /**
     * Names this table so the columns a reader hides, and the widths they drag
     * columns to, are remembered on this device (`localStorage`). Unique per
     * table, stable across releases. Omit it and the choices last for this
     * visit only.
     */
    tableId?: string;
    /**
     * What this table's `localStorage` keys start with, when it differs from
     * the `storageKeyPrefix` its `DataTableConfigProvider` sets.
     */
    storageKeyPrefix?: string;
    /**
     * Rows per page this table opens on while it keeps its own state, when it
     * differs from its `DataTableConfigProvider`. A table controlled through
     * `state` opens on that state's `perPage`, and
     * `initialState.pagination.pageSize` wins over both.
     */
    defaultPageSize?: number;
    /**
     * Place column filter popovers inside `DataTableColumnHeader` instead of
     * rendering desktop toolbar filter pills.
     */
    filterInHeader?: boolean;
  };

/**
 * Build the TanStack table, with its shareable state held outside the table.
 *
 * The table is `manual*` on all three axes: sorting, filtering and pagination
 * are the caller's server-side query inputs, and this hook only decides what
 * the next state is.
 *
 * No column is ever hidden for lack of width. The identifying (first) column
 * is pinned left and an `actions` column right, the rest scroll sideways, and
 * only the reader hides columns — through the toolbar's Columns menu.
 *
 * On wide screens the reader may drag a column edge to resize it (see
 * `DataTableResizeHandle`); the selection, actions, and `"fit"` columns keep
 * their width.
 */
export function useDataTable<TData>(props: UseDataTableProps<TData>) {
  const {
    pageCount,
    initialState,
    state: stateProp,
    onStateChange: onStateChangeProp,
    enableRowSelection = false,
    tableId,
    storageKeyPrefix,
    defaultPageSize,
    filterInHeader = false,
    columns: callerColumns,
    ...tableProps
  } = props;
  const config = useDataTableConfig();

  const preparedColumns = React.useMemo(
    () => prepareColumns(callerColumns, { filterInHeader }),
    [callerColumns, filterInHeader],
  );
  const { columns, defaultPinning, ...columnLayout } = useReaderColumnLayout({
    callerColumns: preparedColumns,
    initialVisibility: initialState?.columnVisibility,
    initialPinning: initialState?.columnPinning,
    tableId,
    storageKeyPrefix: storageKeyPrefix ?? config.storageKeyPrefix,
  });

  const [localState, setLocalState] = React.useState<DataTableState>(() =>
    toInitialState(initialState, defaultPageSize ?? config.defaultPageSize),
  );
  const state = stateProp ?? localState;
  const onStateChange = onStateChangeProp ?? setLocalState;

  const [rowSelection, setRowSelection] = React.useState<RowSelectionState>(initialState?.rowSelection ?? {});
  const pinnedInitialState = React.useMemo(
    () => ({ ...initialState, columnPinning: defaultPinning }),
    [initialState, defaultPinning],
  );
  const { pagination, onPaginationChange } = usePaginationState(state, onStateChange);
  const { sorting, onSortingChange } = useSortingState<TData>(columns, state, onStateChange);
  const { columnFilters, onColumnFiltersChange, dataTableFilterState } = useColumnFilterState({
    columns,
    state,
    onStateChange,
  });

  const table = useReactTable({
    ...tableProps,
    columns,
    initialState: pinnedInitialState,
    pageCount,
    state: {
      pagination,
      sorting,
      columnPinning: columnLayout.columnPinning,
      columnVisibility: columnLayout.columnVisibility,
      columnSizing: columnLayout.columnSizing,
      rowSelection,
      columnFilters,
    },
    defaultColumn: { ...tableProps.defaultColumn, enableColumnFilter: false },
    enableRowSelection,
    enableColumnPinning: true,
    enableColumnResizing: true,
    columnResizeMode: "onChange",
    onRowSelectionChange: setRowSelection,
    onPaginationChange,
    onSortingChange,
    onColumnFiltersChange,
    onColumnPinningChange: columnLayout.onColumnPinningChange,
    onColumnVisibilityChange: columnLayout.onColumnVisibilityChange,
    onColumnSizingChange: columnLayout.onColumnSizingChange,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
    getFacetedMinMaxValues: getFacetedMinMaxValues(),
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    meta: { ...tableProps.meta, filterInHeader, dataTableFilterState },
  });

  return React.useMemo(() => ({ table, state }), [table, state]);
}

function usePaginationState(state: DataTableState, onStateChange: (next: DataTableState) => void) {
  const pagination = React.useMemo<PaginationState>(
    () => ({ pageIndex: state.page - 1, pageSize: state.perPage }),
    [state.page, state.perPage],
  );

  const onPaginationChange = React.useCallback(
    (updaterOrValue: Updater<PaginationState>) => {
      const next = functionalUpdate(updaterOrValue, pagination);
      onStateChange({ ...state, page: next.pageIndex + 1, perPage: next.pageSize });
    },
    [pagination, state, onStateChange],
  );

  return { pagination, onPaginationChange };
}

function useSortingState<TData>(
  columns: readonly ColumnDef<TData>[],
  state: DataTableState,
  onStateChange: (next: DataTableState) => void,
) {
  const columnIds = React.useMemo(() => new Set(columns.flatMap(({ id }) => (id ? [id] : []))), [columns]);
  const sorting = React.useMemo(() => parseSortingState<TData>(state.sort, columnIds), [state.sort, columnIds]);

  const onSortingChange = React.useCallback(
    (updaterOrValue: Updater<SortingState>) => {
      const next = functionalUpdate(updaterOrValue, sorting);
      onStateChange({ ...state, sort: next.map((sort) => ({ id: sort.id, desc: sort.desc })) });
    },
    [sorting, state, onStateChange],
  );

  return { sorting, onSortingChange };
}

function toInitialState<TData>(
  initialState: DataTableInitialState<TData> | undefined,
  defaultPageSize: number,
): DataTableState {
  return {
    ...defaultDataTableState,
    page: (initialState?.pagination?.pageIndex ?? 0) + 1,
    perPage: initialState?.pagination?.pageSize ?? defaultPageSize,
    sort: initialState?.sorting?.map((sort) => ({ ...sort })) ?? [],
  };
}
