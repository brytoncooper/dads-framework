import * as React from "react";

type FilterPopoverState = {
  readonly openColumnId: string | null;
  readonly setOpenColumnId: React.Dispatch<React.SetStateAction<string | null>>;
};

const FilterPopoverStateContext = React.createContext<FilterPopoverState | undefined>(undefined);

/**
 * Holds which column's header filter popover is open, for one whole table.
 *
 * Why it lives at the table: one open id means opening a popover closes every
 * other one, and the open state survives a header remounting. Filtering a
 * column rebuilds the columns on many pages (their options follow the data),
 * which remounts each header; a popover that kept its own `open` state would
 * snap shut the moment its first filter value was applied.
 */
export function DataTableFilterPopoverStateProvider({ children }: { readonly children: React.ReactNode }) {
  const [openColumnId, setOpenColumnId] = React.useState<string | null>(null);
  const value = React.useMemo(() => ({ openColumnId, setOpenColumnId }), [openColumnId]);
  return <FilterPopoverStateContext.Provider value={value}>{children}</FilterPopoverStateContext.Provider>;
}

/**
 * Open state for one column's filter popover. Inside a `DataTable` it is the
 * table's single shared slot; a header rendered outside one keeps its own.
 */
export function useColumnFilterPopoverOpen(columnId: string): {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  /** True while a different column's popover holds the table's open slot. */
  readonly anotherColumnIsOpen: boolean;
} {
  const shared = React.useContext(FilterPopoverStateContext);
  const [localOpen, setLocalOpen] = React.useState(false);

  const setSharedOpenColumnId = shared?.setOpenColumnId;
  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      if (setSharedOpenColumnId === undefined) {
        setLocalOpen(nextOpen);
        return;
      }
      setSharedOpenColumnId((current) => (nextOpen ? columnId : current === columnId ? null : current));
    },
    [columnId, setSharedOpenColumnId],
  );

  if (shared === undefined) {
    return { open: localOpen, setOpen, anotherColumnIsOpen: false };
  }
  return {
    open: shared.openColumnId === columnId,
    setOpen,
    anotherColumnIsOpen: shared.openColumnId !== null && shared.openColumnId !== columnId,
  };
}
