import * as React from "react";

/**
 * What the toolbar in a `DataTable`'s top bar tells the table about itself, so
 * the table can skip a band with nothing in it and know whether the reader has
 * a Columns menu to bring hidden columns back from.
 */
export type DataTableTopBarContent = {
  /** The toolbar draws at least one control or applied chip. */
  readonly drawsControls: boolean;
  /** The toolbar draws a Columns menu. */
  readonly hasColumnsMenu: boolean;
};

/**
 * What the table assumes until a toolbar reports (and again after it leaves):
 * the children draw something, and none of it is a Columns menu.
 */
export const UNREPORTED_TOP_BAR_CONTENT: DataTableTopBarContent = {
  drawsControls: true,
  hasColumnsMenu: false,
};

type DataTableTopBarValue = {
  readonly report: (content: DataTableTopBarContent) => void;
};

const DataTableTopBarContext = React.createContext<DataTableTopBarValue | null>(null);

/**
 * Marks everything rendered inside as sitting in a `DataTable`'s top bar (the
 * band drawn inside the table frame above the column headers), so a
 * `DataTableToolbar` there drops its own padding and tightens its spacing, and
 * lets that toolbar report what it draws through `onContentChange`.
 */
export function DataTableTopBarProvider({
  children,
  onContentChange,
}: {
  readonly children: React.ReactNode;
  readonly onContentChange: (content: DataTableTopBarContent) => void;
}) {
  const value = React.useMemo(() => ({ report: onContentChange }), [onContentChange]);
  return React.createElement(DataTableTopBarContext.Provider, { value }, children);
}

/** True while rendering inside a `DataTable`'s top bar. */
export function useIsInDataTableTopBar(): boolean {
  return React.useContext(DataTableTopBarContext) !== null;
}

/**
 * Tells the surrounding `DataTable` what this toolbar draws. A no-op outside a
 * top bar. Reports before paint, and takes the report back when the toolbar
 * unmounts.
 */
export function useReportDataTableTopBarContent({ drawsControls, hasColumnsMenu }: DataTableTopBarContent): void {
  const report = React.useContext(DataTableTopBarContext)?.report;
  React.useLayoutEffect(() => {
    if (report === undefined) return;
    report({ drawsControls, hasColumnsMenu });
    return () => {
      report(UNREPORTED_TOP_BAR_CONTENT);
    };
  }, [report, drawsControls, hasColumnsMenu]);
}
