import { useId, useState } from "react";

import { Input } from "../../../forms/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";

type DataTablePagePickerProps = {
  /**
   * One-based page the table is on, as the URL asked for it. It can exceed
   * `pageCount` (a stale link, rows deleted since): that is how the picker
   * knows the reader still needs a way back into range.
   */
  currentPage: number;
  pageCount: number;
  /** Receives a one-based page already clamped to `1..pageCount`. */
  onJumpToPage: (page: number) => void;
};

/**
 * "Page [ 3 ] of 12": type a page number, press Enter or leave the field to
 * jump there; Escape puts the current page back.
 *
 * The typed text is a draft that exists only while the reader edits it, and
 * only for the page it was started on: if the page changes elsewhere (Next
 * page, a filter) the draft is dropped. With no draft the field shows
 * `currentPage`, so it follows paging, filtering and a changed page count.
 */
export function DataTablePagePicker({ currentPage, pageCount, onJumpToPage }: DataTablePagePickerProps) {
  const t = useDataTableCopy();
  const inputId = useId();
  const [typed, setTyped] = useState<{
    text: string;
    startedOnPage: number;
  } | null>(null);
  if (typed !== null && typed.startedOnPage !== currentPage) {
    // The page moved elsewhere: forget the draft so it cannot resurface later.
    setTyped(null);
  }
  const draft = typed?.startedOnPage === currentPage ? typed.text : null;
  const lastPage = Math.max(pageCount, 1);

  function commitDraft() {
    const typedPage = parseWholeNumber(draft);
    setTyped(null);
    if (typedPage === null) return;

    const targetPage = Math.min(Math.max(typedPage, 1), lastPage);
    if (targetPage !== currentPage) onJumpToPage(targetPage);
  }

  return (
    <div className="flex items-center gap-2 font-medium text-sm">
      <label htmlFor={inputId} className="whitespace-nowrap">
        {t("dataTable.pagination.pageLabel")}
      </label>
      <Input
        id={inputId}
        type="number"
        size="sm"
        inputMode="numeric"
        min={1}
        max={lastPage}
        step={1}
        disabled={lastPage <= 1 && currentPage <= 1}
        value={draft ?? String(currentPage)}
        onChange={(event) => {
          setTyped({ text: event.target.value, startedOnPage: currentPage });
        }}
        onBlur={(event) => {
          if (isMovingIntoMenu(event.relatedTarget)) {
            // Opening "Rows per Page" moves focus into its menu: that is not
            // finishing the edit, so the draft is dropped, not jumped to.
            setTyped(null);
            return;
          }
          commitDraft();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitDraft();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            setTyped(null);
          }
        }}
        className="w-16 px-1 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span className="whitespace-nowrap">{t("dataTable.pagination.pageCount", { pageCount })}</span>
    </div>
  );
}

/** True when focus is leaving the field for an open menu (a listbox portal). */
function isMovingIntoMenu(nextFocus: EventTarget | null): boolean {
  return nextFocus instanceof Element && nextFocus.closest('[role="listbox"]') !== null;
}

/** `"7"` is 7; `""`, `"2.5"` and `"abc"` are not a page, so the field reverts. */
function parseWholeNumber(text: string | null): number | null {
  if (text === null || !/^\d+$/.test(text.trim())) return null;
  return Number(text.trim());
}
