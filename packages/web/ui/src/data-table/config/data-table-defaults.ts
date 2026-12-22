/** What a host may set once for every shared data table it renders. */
export type DataTableConfigValue = {
  /** Rows per page a table opens on when nothing more specific is asked for. */
  readonly defaultPageSize: number;
  /**
   * What every `localStorage` key a table writes starts with, before the
   * table's own id. Changing it leaves the layouts readers saved under the old
   * prefix behind, so a host that renames it keeps its previous value here.
   */
  readonly storageKeyPrefix: string;
};

/**
 * What a table uses with no `DataTableConfigProvider` above it. Plain data in
 * its own file so route files can read it without loading a component.
 */
export const DEFAULT_DATA_TABLE_CONFIG: DataTableConfigValue = {
  defaultPageSize: 25,
  storageKeyPrefix: "dads.data-table",
};
