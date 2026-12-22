import { type Column, flexRender, type Header, type Table as TanstackTable } from "@tanstack/react-table";
import { Pin } from "lucide-react";

import { TableHead } from "../../../display/index.js";
import { cn } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { readColumnLabel } from "../../lib/column-label.js";
import { ACTIONS_COLUMN_ID, isSelectionColumnId } from "../../lib/column-roles.js";
import {
  getColumnPinningStyle,
  readColumnWidthStyle,
  readPinnedAttribute,
  readPinnedEdgeAttribute,
} from "../../lib/data-table.js";
import { DataTableResizeHandle } from "./data-table-resize-handle.js";
import { PINNED_EDGE_CLASS_NAME } from "./data-table-scroll-frame.js";

/**
 * One desktop header cell. Supports hover-revealed user column pinning and a
 * between-column resize handle (omitted on the last visible column).
 */
export function DataTableHeaderCell<TData>({
  header,
  table,
  isLastColumn,
  pinnedOffsets,
}: {
  readonly header: Header<TData, unknown>;
  readonly table: TanstackTable<TData>;
  readonly isLastColumn: boolean;
  readonly pinnedOffsets: ReadonlyMap<string, number>;
}) {
  const { column } = header;
  const resizable = !isLastColumn && isResizable(header);
  const isRightAligned = column.columnDef.meta?.align === "right";
  const pinButton = isPinnable(header) ? <PinColumnButton key="pin" column={column} /> : null;
  const title = (
    <div key="title" className="min-w-0 truncate">
      {header.isPlaceholder ? null : flexRender(column.columnDef.header, header.getContext())}
    </div>
  );

  return (
    <TableHead
      colSpan={header.colSpan}
      data-column-id={column.id}
      data-pinned={readPinnedAttribute(column)}
      data-pinned-edge={readPinnedEdgeAttribute(column)}
      className={cn("group/th", PINNED_EDGE_CLASS_NAME, resizable && "relative pr-3", isRightAligned && "text-right")}
      style={{
        ...getColumnPinningStyle({ column, pinnedOffsets }),
        ...readColumnWidthStyle(column, table),
      }}
    >
      <div className={cn("flex min-w-0 items-center gap-1", isRightAligned ? "justify-end" : "justify-between")}>
        {isRightAligned ? [pinButton, title] : [title, pinButton]}
      </div>
      {resizable ? <DataTableResizeHandle header={header} table={table} /> : null}
    </TableHead>
  );
}

function isResizable<TData>({ isPlaceholder, column }: Header<TData, unknown>): boolean {
  return !isPlaceholder && column.getCanResize();
}

/** The selection and actions columns keep the place the table gives them. */
function isPinnable<TData>({ isPlaceholder, column }: Header<TData, unknown>): boolean {
  return (
    !isPlaceholder &&
    column.getCanPin() &&
    !isSelectionColumnId(column.id) &&
    column.id !== ACTIONS_COLUMN_ID &&
    column.columnDef.header !== ""
  );
}

function PinColumnButton<TData>({ column }: { readonly column: Column<TData> }) {
  const t = useDataTableCopy();
  const isPinnedLeft = column.getIsPinned() === "left";
  const label = t(isPinnedLeft ? "dataTable.columns.unpinNamed" : "dataTable.columns.pinNamed", {
    columnLabel: readColumnLabel({
      id: column.id,
      metaLabel: column.columnDef.meta?.label,
      header: column.columnDef.header,
    }),
  });

  return (
    <button
      type="button"
      data-slot="data-table-pin-button"
      aria-label={label}
      aria-pressed={isPinnedLeft}
      title={label}
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity motion-reduce:transition-none hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        isPinnedLeft ? "opacity-100 text-primary hover:text-primary" : "opacity-0 group-hover/th:opacity-100",
      )}
      onClick={(event) => {
        event.stopPropagation();
        column.pin(isPinnedLeft ? false : "left");
      }}
    >
      <Pin aria-hidden="true" className="size-3" />
    </button>
  );
}
