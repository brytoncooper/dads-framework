import {
  type ColumnDef,
  type ColumnPinningState,
  type ColumnSizingState,
  functionalUpdate,
  type Updater,
  type VisibilityState,
} from "@tanstack/react-table";
import * as React from "react";

import {
  type ColumnLayoutScope,
  readBrowserStorage,
  readStoredColumnPinning,
  readStoredColumnSizing,
  readStoredColumnVisibility,
  writeStoredColumnPinning,
  writeStoredColumnSizing,
  writeStoredColumnVisibility,
} from "../lib/column-layout-storage.js";
import {
  defaultColumnPinning,
  mergeReaderVisibility,
  readHideableColumnIds,
  withColumnRoles,
} from "../lib/column-roles.js";
import {
  clampStoredColumnSizing,
  mergeReaderSizing,
  pickReaderSizing,
  readResizableColumnIds,
  withColumnResizing,
} from "../lib/column-sizing.js";

/** The column layout `useDataTable` hands TanStack: roles, pins, visibility, and widths. */
export type ReaderColumnLayout<TData> = {
  readonly columns: ColumnDef<TData>[];
  readonly defaultPinning: ColumnPinningState;
} & ReaderPinning &
  ReaderVisibility &
  ReaderSizing;

type ReaderPinning = {
  readonly columnPinning: ColumnPinningState;
  readonly onColumnPinningChange: (updaterOrValue: Updater<ColumnPinningState>) => void;
};

type ReaderVisibility = {
  readonly columnVisibility: VisibilityState;
  readonly onColumnVisibilityChange: (updaterOrValue: Updater<VisibilityState>) => void;
};

type ReaderSizing = {
  readonly columnSizing: ColumnSizingState;
  readonly onColumnSizingChange: (updaterOrValue: Updater<ColumnSizingState>) => void;
};

/**
 * Which columns show, where they pin, and how wide they are. The identifying,
 * selection, and actions columns can never be hidden; the reader hides the
 * rest, starting from the page's `initialVisibility` overlaid with what the
 * reader chose for `tableId` last time. Pins and dragged widths come back the
 * same way, and every change is remembered under
 * `<storageKeyPrefix>.<tableId>`.
 */
export function useReaderColumnLayout<TData>({
  callerColumns,
  initialVisibility,
  initialPinning,
  tableId,
  storageKeyPrefix,
}: {
  readonly callerColumns: readonly ColumnDef<TData>[];
  readonly initialVisibility: VisibilityState | undefined;
  readonly initialPinning?: ColumnPinningState | undefined;
} & ColumnLayoutScope): ReaderColumnLayout<TData> {
  const scope = React.useMemo<ColumnLayoutScope>(() => ({ storageKeyPrefix, tableId }), [storageKeyPrefix, tableId]);
  const columns = React.useMemo(() => withColumnResizing(withColumnRoles(callerColumns)), [callerColumns]);
  const defaultPinning = React.useMemo(
    () => initialPinning ?? defaultColumnPinning(columns),
    [initialPinning, columns],
  );

  return {
    columns,
    defaultPinning,
    ...useReaderPinning(scope, defaultPinning),
    ...useReaderVisibility(scope, columns, initialVisibility),
    ...useReaderSizing(scope, columns),
  };
}

function useReaderPinning(scope: ColumnLayoutScope, defaultPinning: ColumnPinningState): ReaderPinning {
  const [storedPinning, setStoredPinning] = React.useState<ColumnPinningState | null>(() =>
    readStoredColumnPinning(readBrowserStorage(), scope),
  );
  const columnPinning = storedPinning ?? defaultPinning;

  const onColumnPinningChange = React.useCallback(
    (updaterOrValue: Updater<ColumnPinningState>) => {
      const next = functionalUpdate(updaterOrValue, columnPinning);
      // Back on the default pins is nothing chosen, so a later change to the
      // table's own defaults still reaches this reader.
      const chosen = samePinning(next, defaultPinning) ? null : next;
      setStoredPinning(chosen);
      writeStoredColumnPinning(readBrowserStorage(), scope, chosen);
    },
    [columnPinning, defaultPinning, scope],
  );

  return { columnPinning, onColumnPinningChange };
}

function useReaderVisibility<TData>(
  scope: ColumnLayoutScope,
  columns: readonly ColumnDef<TData>[],
  initialVisibility: VisibilityState | undefined,
): ReaderVisibility {
  const hideableIds = React.useMemo(() => readHideableColumnIds(columns), [columns]);
  const [columnVisibility, setColumnVisibility] = React.useState<VisibilityState>(() => ({
    ...initialVisibility,
    ...readStoredColumnVisibility(readBrowserStorage(), scope),
  }));

  const onColumnVisibilityChange = React.useCallback(
    (updaterOrValue: Updater<VisibilityState>) => {
      const next = functionalUpdate(updaterOrValue, columnVisibility);
      setColumnVisibility(next);
      const storage = readBrowserStorage();
      const stored = readStoredColumnVisibility(storage, scope);
      writeStoredColumnVisibility(storage, scope, mergeReaderVisibility({ stored, current: next, hideableIds }));
    },
    [columnVisibility, hideableIds, scope],
  );

  return { columnVisibility, onColumnVisibilityChange };
}

/**
 * Only resizable columns (not the selection, actions, or `"fit"` columns)
 * keep a dragged width.
 */
function useReaderSizing<TData>(scope: ColumnLayoutScope, columns: readonly ColumnDef<TData>[]): ReaderSizing {
  const resizableIds = React.useMemo(() => readResizableColumnIds(columns), [columns]);

  // Every stored width, including those of columns this view does not show
  // yet. A column that appears later (a status column once a filter widens
  // the list) finds its saved width here, and a drag never erases it.
  const [storedSizing, setStoredSizing] = React.useState<ColumnSizingState>(() =>
    readStoredColumnSizing(readBrowserStorage(), scope),
  );
  // A drag sends several updates before React re-renders, so each one builds
  // on the latest widths rather than on the last rendered state.
  const latestStoredSizing = React.useRef(storedSizing);

  // TanStack only sees the widths of the columns on screen now, clamped up to
  // each column's declared minSize so old stored layouts never crush cells.
  const columnSizing = React.useMemo(
    () => clampStoredColumnSizing(pickReaderSizing(storedSizing, resizableIds), columns),
    [storedSizing, resizableIds, columns],
  );

  const onColumnSizingChange = React.useCallback(
    (updaterOrValue: Updater<ColumnSizingState>) => {
      const current = functionalUpdate(updaterOrValue, pickReaderSizing(latestStoredSizing.current, resizableIds));
      const next = mergeReaderSizing({ stored: latestStoredSizing.current, current, resizableIds });
      latestStoredSizing.current = next;
      setStoredSizing(next);
      const storage = readBrowserStorage();
      const stored = readStoredColumnSizing(storage, scope);
      writeStoredColumnSizing(storage, scope, mergeReaderSizing({ stored, current, resizableIds }));
    },
    [resizableIds, scope],
  );

  return { columnSizing, onColumnSizingChange };
}

function samePinning(left: ColumnPinningState, right: ColumnPinningState): boolean {
  return sameColumnOrder(left.left, right.left) && sameColumnOrder(left.right, right.right);
}

function sameColumnOrder(left: readonly string[] = [], right: readonly string[] = []): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}
