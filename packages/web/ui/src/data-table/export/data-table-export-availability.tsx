import { createContext, type ReactNode, useContext } from "react";

const DataTableExportEnabledContext = createContext(true);

/**
 * Controls whether shared `DataTableExportButton` and `DataTableExportDialog`
 * controls render in a subtree. Defaults to `true` when unprovided so
 * standalone kit usage and unit tests render exports directly.
 */
export function DataTableExportProvider({
  enabled,
  children,
}: {
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  return <DataTableExportEnabledContext.Provider value={enabled}>{children}</DataTableExportEnabledContext.Provider>;
}

/** Whether table CSV/Excel export controls are enabled in the current subtree. */
export function useDataTableExportEnabled(): boolean {
  return useContext(DataTableExportEnabledContext);
}
