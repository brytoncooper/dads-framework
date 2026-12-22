import type { Column, Table } from "@tanstack/react-table";
import { RotateCcw, Settings } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../overlays/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { readColumnLabel } from "../../lib/column-label.js";
import { listLayoutResets } from "../../lib/reset-layout.js";
import { countReaderHiddenColumns, readReaderHideableColumns } from "../../lib/reader-hidden-columns.js";
import { QuietButton } from "../ui/quiet-button.js";

/**
 * The toolbar's Settings menu: a quiet button with Reset Layout (which shows
 * every reader-hidden column, resets dragged widths and column pins, and
 * returns sorting to the table's starting sort when declared) above one
 * checkbox per column the reader may hide. Nothing is hidden until the reader
 * unticks it here; the identifying, selection, and actions columns are never
 * offered, and the last visible column cannot be unticked. While any column is
 * hidden the button says how many ("Settings · 2 Hidden", named
 * "Settings, 2 Hidden"), so hidden data is never out of sight and Reset Layout
 * is one menu away.
 *
 * Non-modal on purpose: a modal menu locks page scroll, which takes the
 * scrollbar away and slides the whole table sideways while the menu is open.
 * Non-modal keeps the table where it was, and the reader can still scroll it
 * to watch a column come and go.
 */
export function DataTableColumnsMenu<TData>({ table }: { readonly table: Table<TData> }) {
  const t = useDataTableCopy();
  const columns = readReaderHideableColumns(table);
  if (columns.length === 0) return null;
  const hiddenCount = countReaderHiddenColumns(table);
  const resets = listLayoutResets(table);

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <QuietButton
          type="button"
          size="sm"
          aria-label={hiddenCount > 0 ? t("dataTable.columns.menuWithHidden", {}, hiddenCount) : undefined}
        >
          <Settings aria-hidden="true" />
          {t("dataTable.action.settings")}
          {hiddenCount > 0 ? (
            <span data-slot="data-table-columns-hidden-count">
              <span aria-hidden="true" className="mr-1.5">
                ·
              </span>
              {t("dataTable.columns.hiddenCount", {}, hiddenCount)}
            </span>
          ) : null}
        </QuietButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 w-56">
        <DropdownMenuItem
          disabled={resets.length === 0}
          onSelect={() => {
            for (const reset of resets) reset();
          }}
        >
          <RotateCcw aria-hidden="true" className="size-4" />
          {t("dataTable.columns.resetLayout")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("dataTable.columns.heading")}</DropdownMenuLabel>
        {columns.map((column) => (
          <ColumnCheckboxItem key={column.id} column={column} isLastVisible={isLastVisibleColumn(table, column)} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ColumnCheckboxItem<TData>({
  column,
  isLastVisible,
}: {
  readonly column: Column<TData>;
  readonly isLastVisible: boolean;
}) {
  return (
    <DropdownMenuCheckboxItem
      checked={column.getIsVisible()}
      disabled={isLastVisible}
      onCheckedChange={(checked) => {
        column.toggleVisibility(checked);
      }}
      onSelect={(event) => {
        event.preventDefault();
      }}
    >
      {readColumnLabel({
        id: column.id,
        metaLabel: column.columnDef.meta?.label,
        header: column.columnDef.header,
      })}
    </DropdownMenuCheckboxItem>
  );
}

function isLastVisibleColumn<TData>(table: Table<TData>, column: Column<TData>): boolean {
  return column.getIsVisible() && table.getVisibleLeafColumns().length === 1;
}
