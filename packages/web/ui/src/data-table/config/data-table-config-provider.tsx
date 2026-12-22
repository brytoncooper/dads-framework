import * as React from "react";

import { type DataTableConfigValue, DEFAULT_DATA_TABLE_CONFIG } from "./data-table-defaults.js";

const DataTableConfigContext = React.createContext<DataTableConfigValue>(DEFAULT_DATA_TABLE_CONFIG);

export type DataTableConfigProviderProps = Partial<DataTableConfigValue> & {
  readonly children?: React.ReactNode;
};

/**
 * Sets the page size and storage key prefix for every shared data table below
 * it. A setting left out keeps the value of the provider above, and the Dads
 * default at the top, so a nested provider can change one without restating
 * the other. A table's own `defaultPageSize` or `storageKeyPrefix` option
 * still wins.
 *
 * Tables whose state lives in the URL read their page size from the route's
 * search schema instead: build it with
 * `createDataTableSearch({ defaultPageSize })` and pass the same number here.
 */
export function DataTableConfigProvider({ defaultPageSize, storageKeyPrefix, children }: DataTableConfigProviderProps) {
  const inherited = useDataTableConfig();
  const value = React.useMemo<DataTableConfigValue>(
    () => ({
      defaultPageSize: defaultPageSize ?? inherited.defaultPageSize,
      storageKeyPrefix: storageKeyPrefix ?? inherited.storageKeyPrefix,
    }),
    [defaultPageSize, storageKeyPrefix, inherited],
  );
  return <DataTableConfigContext.Provider value={value}>{children}</DataTableConfigContext.Provider>;
}

/** The page size and storage key prefix in force for tables rendered here. */
export function useDataTableConfig(): DataTableConfigValue {
  return React.useContext(DataTableConfigContext);
}
