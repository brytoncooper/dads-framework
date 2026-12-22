import { Download } from "lucide-react";

import { QuietButton } from "../components/ui/quiet-button.js";
import { useDataTableCopy } from "../copy/data-table-copy.js";
import { useIsPhoneWidth } from "../hooks/use-is-phone-width.js";
import { useDataTableExportEnabled } from "./data-table-export-availability.js";
import type { DataTableExportButtonProps } from "./export-types.js";

/**
 * Opens a table's Generate CSV dialog: a quiet small button for the toolbar's
 * trailing slot. Phones and export-disabled subtrees draw nothing.
 */
export function DataTableExportButton({ onClick, disabled = false }: DataTableExportButtonProps) {
  const t = useDataTableCopy();
  const phone = useIsPhoneWidth();
  const enabled = useDataTableExportEnabled();
  if (!enabled || phone) return null;

  return (
    <QuietButton type="button" size="sm" disabled={disabled} onClick={onClick}>
      <Download aria-hidden="true" />
      {t("dataTable.export.action.generateCsv")}
    </QuietButton>
  );
}
