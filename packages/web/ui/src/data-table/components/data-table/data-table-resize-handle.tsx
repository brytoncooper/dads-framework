import type { Header, Table } from "@tanstack/react-table";
import * as React from "react";

import { cn } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { readColumnLabel } from "../../lib/column-label.js";
import { clampColumnWidth, COLUMN_RESIZE_KEYBOARD_STEP, MIN_RESIZED_COLUMN_WIDTH } from "../../lib/column-sizing.js";

/** Where a drag's column starts and the narrowest the drag may make it. */
type DragStart = {
  readonly width: number;
  readonly floor: number;
};

type Drag = {
  readonly pointerId: number;
  readonly startX: number;
  /**
   * Null until the pointer first moves. A press that never moves (a click, or
   * either half of a double-click) is not a resize, so it must not freeze the
   * other columns' widths.
   */
  readonly start: DragStart | null;
};

/**
 * The drag handle on the right edge of a resizable desktop header cell. Drag
 * it to make the column wider or narrower, press Left or Right to move the
 * edge one step, and double-click it to put the column back to its default
 * width. A press only becomes a resize once the pointer moves. It sits outside
 * the header's sort button and swallows its own pointer and click events, so
 * resizing never sorts the column.
 */
export function DataTableResizeHandle<TData>({
  header,
  table,
}: {
  readonly header: Header<TData, unknown>;
  readonly table: Table<TData>;
}) {
  const t = useDataTableCopy();
  const column = header.column;
  const dragRef = React.useRef<Drag | null>(null);
  // Until the reader resizes, TanStack only knows the nominal size, so the
  // drawn width is read off the header cell when the handle is reached.
  const [drawnWidth, setDrawnWidth] = React.useState<number | null>(null);
  if (!column.getCanResize()) return null;

  const minWidth = column.columnDef.minSize ?? 0;
  const label = t("dataTable.columns.resizeNamed", {
    columnLabel: readColumnLabel({
      id: column.id,
      metaLabel: column.columnDef.meta?.label,
      header: column.columnDef.header,
    }),
  });

  function setWidth(width: number, floor: number): void {
    table.setColumnSizing((sizing) => ({
      ...sizing,
      [column.id]: clampColumnWidth(width, floor),
    }));
  }

  function measureDrawnWidth(handle: HTMLElement): void {
    setDrawnWidth(handle.parentElement?.getBoundingClientRect().width ?? null);
  }

  /**
   * Measure only the dragged column's drawn width and enforce its declared
   * minimum floor — never freeze sibling columns at squeezed widths.
   */
  function startResizing(handle: HTMLElement): {
    readonly width: number;
    readonly floor: number;
  } {
    const floor = column.columnDef.minSize ?? MIN_RESIZED_COLUMN_WIDTH;
    const measured = handle.parentElement?.getBoundingClientRect().width ?? 0;
    const current = table.getState().columnSizing[column.id];
    const width = clampColumnWidth(current ?? (measured > 0 ? measured : column.getSize()), floor);
    return { width, floor };
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>): void {
    event.preventDefault();
    event.stopPropagation();
    if (event.button !== 0) return;
    capturePointer(event.currentTarget, event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      start: null,
    };
    // Marked from the press, not the first move, so the click that ends any
    // press on the handle never sorts the column. This only flags the press;
    // it freezes no widths and stores nothing.
    table.setColumnSizingInfo((info) => ({
      ...info,
      isResizingColumn: column.id,
    }));
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const start = drag.start ?? beginDrag(drag, event);
    if (start === null) return;
    setWidth(start.width + event.clientX - drag.startX, start.floor);
  }

  /**
   * The drag's first movement: freeze the columns at their drawn widths.
   * Returns null while the pointer is still where it went down.
   */
  function beginDrag(drag: Drag, event: React.PointerEvent<HTMLDivElement>): DragStart | null {
    if (event.clientX === drag.startX) return null;
    const start = startResizing(event.currentTarget);
    dragRef.current = { ...drag, start };
    return start;
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    dragRef.current = null;
    // Cleared after the click that ends this drag has been handled, so the
    // header can tell that click was not meant to sort.
    window.setTimeout(() => {
      table.setColumnSizingInfo((info) => ({
        ...info,
        isResizingColumn: false,
      }));
    }, 0);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    const step =
      event.key === "ArrowRight"
        ? COLUMN_RESIZE_KEYBOARD_STEP
        : event.key === "ArrowLeft"
          ? -COLUMN_RESIZE_KEYBOARD_STEP
          : 0;
    if (step === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const start = startResizing(event.currentTarget);
    setWidth(start.width + step, start.floor);
  }

  const isResizing = column.getIsResizing();
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      // `title` names the separator itself without leaking into the parent
      // `<th>` columnheader's content name or needing `aria-labelledby` on `<th>`.
      title={label}
      aria-valuenow={
        table.getState().columnSizing[column.id] === undefined
          ? Math.round(drawnWidth ?? column.getSize())
          : column.getSize()
      }
      aria-valuemin={minWidth}
      tabIndex={0}
      data-slot="data-table-resize-handle"
      data-resizing={isResizing ? "" : undefined}
      className={cn(
        "absolute inset-y-0 right-0 z-10 w-2.5 cursor-col-resize touch-none select-none focus-visible:outline-none",
        "after:absolute after:inset-y-2.5 after:right-0 after:w-px after:bg-border after:opacity-70 after:transition-all after:motion-reduce:transition-none",
        "hover:after:inset-y-0 hover:after:w-0.5 hover:after:bg-primary hover:after:opacity-100 focus-visible:after:inset-y-0 focus-visible:after:w-0.5 focus-visible:after:bg-ring focus-visible:after:opacity-100",
        isResizing && "after:inset-y-0 after:w-0.5 after:bg-primary after:opacity-100",
      )}
      onPointerEnter={(event) => {
        measureDrawnWidth(event.currentTarget);
      }}
      onFocus={(event) => {
        measureDrawnWidth(event.currentTarget);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onMouseDown={stopEvent}
      onClick={stopEvent}
      onDoubleClick={(event) => {
        stopEvent(event);
        // A column the reader never resized has no width to put back.
        if (table.getState().columnSizing[column.id] === undefined) return;
        column.resetSize();
      }}
      onKeyDown={onKeyDown}
    />
  );
}

function stopEvent(event: React.SyntheticEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Keep the drag's pointer events on the handle even when the pointer leaves
 * it. Environments without pointer capture still resize while the pointer
 * stays over the handle.
 */
function capturePointer(handle: HTMLElement, pointerId: number): void {
  try {
    handle.setPointerCapture(pointerId);
  } catch {
    return;
  }
}
