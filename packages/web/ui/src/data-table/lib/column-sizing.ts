import type { ColumnDef, ColumnSizingState } from "@tanstack/react-table";

import { ACTIONS_COLUMN_ID, isSelectionColumnId, readColumnDefId } from "./column-roles.js";

/** The narrowest a reader can drag a column, so it never collapses to nothing. */
export const MIN_RESIZED_COLUMN_WIDTH = 80;

/** How far one Left/Right arrow press on a resize handle moves the column edge. */
export const COLUMN_RESIZE_KEYBOARD_STEP = 16;

/**
 * The same definitions with resizing switched off for the columns whose width
 * is not the reader's to choose: the selection checkbox, the actions, any
 * `meta.width: "fit"` column (it hugs its content), a column with an empty
 * `header: ""` (a gutter), and one whose `maxSize` pins it to a fixed width.
 * Every other column may be dragged, never narrower than
 * {@link MIN_RESIZED_COLUMN_WIDTH} unless the caller set its own `minSize`.
 */
export function withColumnResizing<TData>(columns: readonly ColumnDef<TData>[]): ColumnDef<TData>[] {
  return columns.map((column) => {
    if (!isResizableColumnDef(column)) {
      return { ...column, enableResizing: false };
    }
    return {
      ...column,
      minSize: column.minSize ?? MIN_RESIZED_COLUMN_WIDTH,
    };
  });
}

/** Ids of the columns a reader may resize, given definitions from `withColumnResizing`. */
export function readResizableColumnIds<TData>(columns: readonly ColumnDef<TData>[]): ReadonlySet<string> {
  return new Set(
    columns.flatMap((column) => {
      const id = readColumnDefId(column);
      return id !== undefined && column.enableResizing !== false ? [id] : [];
    }),
  );
}

/** Only the widths of columns a reader may resize — what is worth remembering. */
export function pickReaderSizing(sizing: ColumnSizingState, resizableIds: ReadonlySet<string>): ColumnSizingState {
  return Object.fromEntries(Object.entries(sizing).filter(([id]) => resizableIds.has(id)));
}

/**
 * What to remember after this view's widths change: this view's own resizable
 * widths on top of every stored width for a column it does not have. Views
 * that share a table id show different columns, so what was dragged in
 * another view must survive this view's drag or reset.
 */
export function mergeReaderSizing({
  stored,
  current,
  resizableIds,
}: {
  readonly stored: ColumnSizingState;
  readonly current: ColumnSizingState;
  readonly resizableIds: ReadonlySet<string>;
}): ColumnSizingState {
  return {
    ...Object.fromEntries(Object.entries(stored).filter(([id]) => !resizableIds.has(id))),
    ...pickReaderSizing(current, resizableIds),
  };
}

/** `width` rounded to whole pixels and never below `minWidth`. */
export function clampColumnWidth(width: number, minWidth: number): number {
  return Math.max(minWidth, Math.round(width));
}

/**
 * Clamp stored reader widths up to each column's declared minimum so saved
 * layouts from earlier builds can never keep a column crushed below its floor.
 */
export function clampStoredColumnSizing<TData>(
  sizing: ColumnSizingState,
  columns: readonly ColumnDef<TData>[],
): ColumnSizingState {
  const minById = new Map<string, number>();
  for (const column of columns) {
    const id = readColumnDefId(column);
    if (id === undefined) continue;
    minById.set(id, column.minSize ?? MIN_RESIZED_COLUMN_WIDTH);
  }
  const clamped: ColumnSizingState = {};
  for (const [id, width] of Object.entries(sizing)) {
    const min = minById.get(id);
    clamped[id] = min === undefined ? width : clampColumnWidth(width, min);
  }
  return clamped;
}

function isResizableColumnDef<TData>(column: ColumnDef<TData>): boolean {
  if (column.enableResizing === false) return false;
  const id = readColumnDefId(column);
  if (isSelectionColumnId(id) || id === ACTIONS_COLUMN_ID) return false;
  if (column.meta?.width === "fit") return false;
  // A gutter: nothing to label a handle with, so nothing to resize.
  if (column.header === "") return false;
  return !declaresFixedWidth(column);
}

/** `maxSize` at or below the column's own minimum leaves nothing to drag. */
function declaresFixedWidth<TData>(column: ColumnDef<TData>): boolean {
  if (column.maxSize === undefined) return false;
  return column.maxSize <= (column.minSize ?? MIN_RESIZED_COLUMN_WIDTH);
}
