import { useCallback, useState } from "react";

import type { DataTableExportDialogProps, DataTableExportOutcome, DataTableExportSelection } from "./export-types.js";

/** What the last Generate left the dialog saying. */
export type ExportGenerationNotice = "none" | "noRows" | "truncated" | "failed";

/** Runs one Generate at a time and holds what it left to say. */
export function useExportGeneration(onGenerate: DataTableExportDialogProps["onGenerate"]) {
  const [notice, setNotice] = useState<ExportGenerationNotice>("none");
  const [running, setRunning] = useState(false);

  const clearNotice = useCallback(() => {
    setNotice("none");
  }, []);

  const generate = (selection: DataTableExportSelection): void => {
    setNotice("none");
    const outcome = onGenerate(selection);
    if (!(outcome instanceof Promise)) {
      setNotice(readNotice(outcome));
      return;
    }
    setRunning(true);
    void outcome
      .then(readNotice)
      .catch((): ExportGenerationNotice => "failed")
      .then((next) => {
        setNotice(next);
        setRunning(false);
      });
  };

  return { notice, running, clearNotice, generate };
}

function readNotice(outcome: DataTableExportOutcome): ExportGenerationNotice {
  switch (outcome) {
    case "empty":
      return "noRows";
    case "truncated":
      return "truncated";
    case "downloaded":
      return "none";
  }
}
