import { flexRender, type Row } from "@tanstack/react-table";
import * as React from "react";

import { TableCell, TableRow } from "../../../display/index.js";
import { cn } from "../../../elements/index.js";

import {
  getColumnPinningStyle,
  readColumnWidthStyle,
  readPinnedAttribute,
  readPinnedEdgeAttribute,
} from "../../lib/data-table.js";
import { readPrimaryRowLink, samePrimaryRowLink } from "../../lib/read-primary-row-link.js";
import { DataTableRowHitArea } from "./data-table-row-hit-area.js";
import { PINNED_EDGE_CLASS_NAME } from "./data-table-scroll-frame.js";

export function DataTableBodyRow<TData>({
  row,
  pinnedOffsets,
}: {
  readonly row: Row<TData>;
  readonly pinnedOffsets: ReadonlyMap<string, number>;
}) {
  const rowRef = React.useRef<HTMLTableRowElement>(null);
  const [rowLink, setRowLink] = React.useState<{
    href: string;
    cellIndex: number;
  } | null>(null);

  const visibleCellKey = row
    .getVisibleCells()
    .map((cell) => cell.id)
    .join("|");

  React.useLayoutEffect(() => {
    const rowElement = rowRef.current;
    setRowLink((current) => {
      const next = rowElement ? readPrimaryRowLink(rowElement) : null;
      return samePrimaryRowLink(current, next) ? current : next;
    });
  }, [row.id, visibleCellKey]);

  return (
    <TableRow ref={rowRef} data-state={row.getIsSelected() && "selected"}>
      {row.getVisibleCells().map((cell, cellIndex) => (
        <TableCell
          key={cell.id}
          className={cn(
            PINNED_EDGE_CLASS_NAME,
            cell.column.columnDef.meta?.align === "right" && "text-right tabular-nums",
            cell.column.columnDef.meta?.cellClassName,
          )}
          data-pinned={readPinnedAttribute(cell.column)}
          data-pinned-edge={readPinnedEdgeAttribute(cell.column)}
          style={{
            ...getColumnPinningStyle({ column: cell.column, pinnedOffsets }),
            ...readColumnWidthStyle(cell.column, cell.getContext().table),
          }}
        >
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
          {rowLink && cellIndex !== rowLink.cellIndex ? <DataTableRowHitArea href={rowLink.href} /> : null}
        </TableCell>
      ))}
    </TableRow>
  );
}
