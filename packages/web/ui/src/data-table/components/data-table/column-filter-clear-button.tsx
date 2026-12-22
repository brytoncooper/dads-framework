import { X } from "lucide-react";

import { Button } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";

/** The Clear Filter button at the foot of a column's filter popover. */
export function ColumnFilterClearButton({ label, onClear }: { readonly label: string; readonly onClear: () => void }) {
  const t = useDataTableCopy();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={t("dataTable.action.clearNamedFilter", { columnLabel: label })}
      className="h-7 w-full justify-center text-xs"
      onClick={onClear}
    >
      <X aria-hidden className="size-3.5" />
      {t("dataTable.action.clearFilter")}
    </Button>
  );
}
