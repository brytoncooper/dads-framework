import type { Column, Table } from "@tanstack/react-table";

import { useLocaleFormatting } from "../../copy/index.js";
import { useDataTableCopy } from "../copy/data-table-copy.js";
import type { FilterGroup } from "../lib/filter-groups.js";
import { describeColumnFilter } from "../lib/header-filter-chips.js";

/**
 * One chip group per column filter applied from a header popover, so the
 * toolbar names it and offers its removal. Empty unless the table keeps its
 * filters in the headers: a toolbar control shows its own applied value.
 */
export function useHeaderFilterChipGroups<TData>(
  table: Table<TData>,
  columns: readonly Column<TData>[],
): readonly FilterGroup[] {
  const t = useDataTableCopy();
  const formatting = useLocaleFormatting();
  if (table.options.meta?.filterInHeader !== true) return [];

  return table.getState().columnFilters.flatMap(({ id, value }) => {
    const column = columns.find((candidate) => candidate.id === id);
    const group = column === undefined ? undefined : describeColumnFilter(column, value, { formatting, t });
    return group === undefined ? [] : [group];
  });
}
