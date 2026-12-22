import type { Table } from "@tanstack/react-table";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import type * as React from "react";

import { FormattedInteger } from "../../../copy/index.js";
import { Button, cn } from "../../../elements/index.js";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "../../../forms/index.js";

import { useDataTableConfig } from "../../config/data-table-config-provider.js";
import { useDataTableCopy } from "../../copy/data-table-copy.js";
import { DataTablePagePicker } from "./data-table-page-picker.js";

const COMMON_PAGE_SIZES = [10, 25, 50, 100];

type DataTablePaginationProps<TData> = React.ComponentProps<"div"> & {
  table: Table<TData>;
  /**
   * The page sizes the reader may choose. Left out, the common ones, plus the
   * page size this host's tables open on and the one in use now.
   */
  pageSizeOptions?: readonly number[];
  withSelectionStatus?: boolean;
};

export function DataTablePagination<TData>({
  table,
  pageSizeOptions,
  withSelectionStatus = false,
  className,
  ...props
}: DataTablePaginationProps<TData>) {
  const t = useDataTableCopy();
  const pageCount = Math.max(table.getPageCount(), 1);
  const { pageIndex, pageSize } = table.getState().pagination;

  return (
    <div
      {...props}
      data-slot="data-table-pagination"
      className={cn(
        "flex w-full flex-col flex-wrap gap-4 p-1 sm:flex-row sm:items-center sm:justify-between sm:gap-8",
        className,
      )}
    >
      {withSelectionStatus && (
        <div className="w-full min-w-0 text-center text-foreground text-sm sm:flex-1 sm:text-left">
          {t(
            "dataTable.pagination.selectedRows",
            {
              totalCount: table.getFilteredRowModel().rows.length,
            },
            table.getFilteredSelectedRowModel().rows.length,
          )}
        </div>
      )}
      <div className="flex w-full flex-wrap items-center justify-center gap-x-4 gap-y-2 sm:ml-auto sm:w-auto sm:justify-end sm:gap-x-6 lg:gap-x-8">
        <PageSizeSelect
          pageSize={pageSize}
          options={pageSizeOptions}
          onPageSizeChange={(next) => {
            table.setPageSize(next);
          }}
        />
        {/* Unclamped on purpose: a stale `?page=99` must stay recognisable as
            page 99 so the picker can still move the reader back into range. */}
        <DataTablePagePicker
          currentPage={pageIndex + 1}
          pageCount={pageCount}
          onJumpToPage={(page) => {
            table.setPageIndex(page - 1);
          }}
        />
        <div className="flex items-center space-x-2">
          <PagingButton
            label={t("dataTable.pagination.first")}
            className="hidden size-8 border-input lg:flex"
            onPress={() => {
              table.setPageIndex(0);
            }}
            disabled={!table.getCanPreviousPage()}
          >
            <ChevronsLeft />
          </PagingButton>
          <PagingButton
            label={t("dataTable.pagination.previous")}
            className="size-8 border-input"
            onPress={() => {
              table.previousPage();
            }}
            disabled={!table.getCanPreviousPage()}
          >
            <ChevronLeft />
          </PagingButton>
          <PagingButton
            label={t("dataTable.pagination.next")}
            className="size-8 border-input"
            onPress={() => {
              table.nextPage();
            }}
            disabled={!table.getCanNextPage()}
          >
            <ChevronRight />
          </PagingButton>
          <PagingButton
            label={t("dataTable.pagination.last")}
            className="hidden size-8 border-input lg:flex"
            onPress={() => {
              table.setPageIndex(pageCount - 1);
            }}
            disabled={!table.getCanNextPage()}
          >
            <ChevronsRight />
          </PagingButton>
        </div>
      </div>
    </div>
  );
}

function PageSizeSelect({
  pageSize,
  options,
  onPageSizeChange,
}: {
  readonly pageSize: number;
  readonly options: readonly number[] | undefined;
  readonly onPageSizeChange: (pageSize: number) => void;
}) {
  const t = useDataTableCopy();
  const { defaultPageSize } = useDataTableConfig();
  const offered =
    options ?? [...new Set([...COMMON_PAGE_SIZES, defaultPageSize, pageSize])].sort((left, right) => left - right);

  return (
    <div className="flex items-center space-x-2">
      <p className="whitespace-nowrap font-medium text-sm">{t("dataTable.pagination.rowsPerPage")}</p>
      <Select
        value={`${pageSize}`}
        onValueChange={(value) => {
          onPageSizeChange(Number(value));
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label={t("dataTable.pagination.rowsPerPage")}
          className="w-auto min-w-18 border-input"
        >
          <SelectValue>
            <FormattedInteger value={pageSize} />
          </SelectValue>
        </SelectTrigger>
        <SelectContent side="top">
          <SelectGroup>
            {offered.map((option) => (
              <SelectItem key={option} value={`${option}`}>
                <FormattedInteger value={option} />
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * A paging button. Pressing one would blur a focused page field first,
 * committing its unfinished draft and jumping before the button's own click
 * lands. Keeping focus where it is lets the click move one page cleanly; the
 * page change then drops the draft.
 */
function PagingButton({
  label,
  className,
  onPress,
  disabled,
  children,
}: {
  readonly label: string;
  readonly className: string;
  readonly onPress: () => void;
  readonly disabled: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      aria-label={label}
      variant="outline"
      size="icon"
      className={className}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={onPress}
      disabled={disabled}
    >
      {children}
    </Button>
  );
}
