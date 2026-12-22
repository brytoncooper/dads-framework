import { type DataTableCopyKey, useDataTableCopy } from "../copy/data-table-copy.js";
import type { ExportGenerationNotice } from "./use-export-generation.js";

/** What the last Generate left to say: nothing, a cut-short file, or a failure. */
export function ExportNotice({
  notice,
  writesExcel,
}: {
  readonly notice: ExportGenerationNotice;
  readonly writesExcel: boolean;
}) {
  const t = useDataTableCopy();
  if (notice === "none") return null;
  if (notice === "truncated") {
    return (
      <p className="text-sm" role="status">
        {t("dataTable.export.truncated")}
      </p>
    );
  }
  return (
    <p className="text-destructive text-sm" role="alert">
      {t(notice === "noRows" ? "dataTable.export.noRowsMatch" : readFailureKey(writesExcel))}
    </p>
  );
}

function readFailureKey(writesExcel: boolean): DataTableCopyKey {
  return writesExcel ? "dataTable.export.failure.excel" : "dataTable.export.failure.csv";
}
