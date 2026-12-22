import { Calendar } from "lucide-react";

import { type LocaleFormatting, useLocaleFormatting } from "../../../copy/index.js";
import { Button } from "../../../elements/index.js";

import { type DataTableCopyTranslator, useDataTableCopy } from "../../copy/data-table-copy.js";
import { countInclusiveCalendarDays, type DateFilterDraft } from "../../lib/date-filter-draft.js";
import { formatShortCalendarDate } from "../../lib/format.js";
import { QuietButton } from "../ui/quiet-button.js";

/** The foot of a date filter popover: what Apply would do, and Clear, Cancel, and Apply. */
export function DateRangeFilterFooter({
  draft,
  hasCommitted,
  label,
  onClear,
  onCancel,
  onApply,
}: {
  readonly draft: DateFilterDraft;
  readonly hasCommitted: boolean;
  readonly label: string;
  readonly onClear: () => void;
  readonly onCancel: () => void;
  readonly onApply: () => void;
}) {
  const t = useDataTableCopy();
  const formatting = useLocaleFormatting();
  const isDraftEmpty = draft.from === undefined && draft.to === undefined;
  const hasNothing = isDraftEmpty && !hasCommitted;
  const summary = isDraftEmpty
    ? describeEmptyDraft(draft, hasCommitted, t)
    : describeDraft(draft, label, formatting, t);

  return (
    <div className="flex flex-col gap-2 border-t bg-muted/40 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Calendar aria-hidden className="size-3 shrink-0" />
        <span className="truncate">{summary}</span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <QuietButton type="button" size="sm" className="h-7 px-2 text-xs" disabled={hasNothing} onClick={onClear}>
          {t("dataTable.action.clear")}
        </QuietButton>
        <div className="flex items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onCancel}>
            {t("dataTable.action.cancel")}
          </Button>
          <Button type="button" size="sm" className="h-7 px-3 text-xs" disabled={hasNothing} onClick={onApply}>
            {draft.from !== undefined && draft.to !== undefined
              ? t("dataTable.date.applyCount", {}, countInclusiveCalendarDays(draft.from, draft.to))
              : t("dataTable.action.apply")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function describeEmptyDraft(draft: DateFilterDraft, hasCommitted: boolean, t: DataTableCopyTranslator): string {
  if (hasCommitted) return t("dataTable.date.summaryCleared");
  return t(draft.mode === "single" ? "dataTable.date.summaryPickSingle" : "dataTable.date.summaryPickWindow");
}

function describeDraft(
  { from, to }: DateFilterDraft,
  columnLabel: string,
  formatting: LocaleFormatting,
  t: DataTableCopyTranslator,
): string {
  const fromText = from === undefined ? "" : formatShortCalendarDate(from, formatting);
  const toText = to === undefined ? "" : formatShortCalendarDate(to, formatting);
  if (to === undefined) return t("dataTable.date.summaryOnOrAfter", { columnLabel, date: fromText });
  if (from === undefined) return t("dataTable.date.summaryOnOrBefore", { columnLabel, date: toText });
  if (countInclusiveCalendarDays(from, to) === 1) {
    return t("dataTable.date.summarySingle", { columnLabel, date: fromText });
  }
  return t("dataTable.date.summaryRange", { columnLabel, from: fromText, to: toText });
}
