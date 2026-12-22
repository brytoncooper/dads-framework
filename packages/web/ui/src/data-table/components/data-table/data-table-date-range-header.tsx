import { Calendar, CalendarRange } from "lucide-react";

import { type LocaleFormatting, resolveReaderTimeZone, useLocaleFormatting } from "../../../copy/index.js";
import { cn } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import type { DateFilterMode } from "../../lib/date-filter-draft.js";

const FILTER_TIME_ZONE = resolveReaderTimeZone();

function formatFullCalendarDate(date: Date, formatting: LocaleFormatting): string {
  return formatting.formatDateTime(date, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: FILTER_TIME_ZONE,
  });
}

const DATE_FILTER_MODES = [
  { mode: "single", labelKey: "dataTable.date.singleDate", Icon: Calendar },
  { mode: "window", labelKey: "dataTable.date.dateWindow", Icon: CalendarRange },
] as const;

/** Chooses between filtering one day and a first-to-last window. */
export function DateFilterModeTabs({
  mode: currentMode,
  onChange,
}: {
  readonly mode: DateFilterMode;
  readonly onChange: (next: DateFilterMode) => void;
}) {
  const t = useDataTableCopy();
  return (
    <div
      role="group"
      aria-label={t("dataTable.date.filterType")}
      className="grid grid-cols-2 gap-1 rounded-md border bg-muted p-0.5"
    >
      {DATE_FILTER_MODES.map(({ mode, labelKey, Icon }) => (
        <button
          key={mode}
          type="button"
          aria-pressed={mode === currentMode}
          className={cn(
            "inline-flex items-center justify-center gap-1.5 rounded-sm px-2 py-1.5 text-xs font-medium transition-colors motion-reduce:transition-none",
            mode === currentMode ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
          onClick={() => {
            onChange(mode);
          }}
        >
          <Icon aria-hidden className={cn("size-3.5", mode === currentMode && "text-primary")} />
          {t(labelKey)}
        </button>
      ))}
    </div>
  );
}

/** The one day a single-date filter has picked, or that none is. */
export function SingleDateReadout({ picked }: { readonly picked: Date | undefined }) {
  const t = useDataTableCopy();
  const formatting = useLocaleFormatting();
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 rounded-md border px-2.5 py-2",
        picked !== undefined ? "border-primary/40 bg-primary/5" : "border-border bg-muted/40",
      )}
    >
      <div className="flex min-w-0 flex-col">
        <span
          className={cn(
            "text-[10px] font-semibold tracking-wider uppercase",
            picked !== undefined ? "text-primary" : "text-muted-foreground",
          )}
        >
          {t("dataTable.date.selectedDate")}
        </span>
        <span
          className={cn(
            "truncate text-xs tabular-nums",
            picked !== undefined ? "font-semibold text-foreground" : "text-muted-foreground",
          )}
        >
          {picked !== undefined ? formatFullCalendarDate(picked, formatting) : t("dataTable.date.pickAnyDay")}
        </span>
      </div>
      <span
        className={cn(
          "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
          picked !== undefined ? "bg-primary/15 text-primary" : "bg-muted font-medium text-muted-foreground",
        )}
      >
        {picked !== undefined ? t("dataTable.date.dayCount", {}, 1) : t("dataTable.date.noDate")}
      </span>
    </div>
  );
}
