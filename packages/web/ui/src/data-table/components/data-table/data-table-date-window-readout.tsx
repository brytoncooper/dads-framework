import { ArrowRight } from "lucide-react";

import { useLocaleFormatting } from "../../../copy/index.js";
import { cn } from "../../../elements/index.js";

import { useDataTableCopy } from "../../copy/data-table-copy.js";
import {
  countInclusiveCalendarDays,
  type DateFilterDraft,
  type DatePreviewRange,
} from "../../lib/date-filter-draft.js";
import { formatShortCalendarDate } from "../../lib/format.js";

/** Where the reader is in picking a window, which decides every line of the readout. */
type WindowStep = "pickingStart" | "pickingEnd" | "previewing" | "openStart" | "openEnd" | "ready";

function readWindowStep(draft: DateFilterDraft, preview: DatePreviewRange | undefined): WindowStep {
  if (draft.phase === "empty") return "pickingStart";
  if (draft.phase === "pickingEnd") return preview?.isPreview === true ? "previewing" : "pickingEnd";
  if (draft.from === undefined) return "openStart";
  return draft.to === undefined ? "openEnd" : "ready";
}

/**
 * The first and last day of a date window, each a button that starts picking
 * that end again, over a line saying what to do next and how many days the
 * window covers. While the reader hovers a last day, it reads that far.
 */
export function DateWindowReadout({
  draft,
  preview,
  onPickStart,
  onPickEnd,
}: {
  readonly draft: DateFilterDraft;
  readonly preview: DatePreviewRange | undefined;
  readonly onPickStart: () => void;
  readonly onPickEnd: () => void;
}) {
  const t = useDataTableCopy();
  const step = readWindowStep(draft, preview);
  const picksEnd = step === "pickingEnd" || step === "previewing";
  const shown = step === "previewing" ? preview : draft;

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[1fr_auto_1fr] items-stretch gap-1.5">
        <WindowEndButton
          label={t("dataTable.date.startDate")}
          day={shown?.from}
          missingText={t(step === "openStart" ? "dataTable.date.noStart" : "dataTable.date.pickStart")}
          isActive={step === "pickingStart"}
          onPick={onPickStart}
        />
        <span aria-hidden className="inline-flex items-center justify-center text-muted-foreground">
          <ArrowRight className="size-3.5" />
        </span>
        <WindowEndButton
          label={t("dataTable.date.endDate")}
          day={step === "pickingEnd" ? undefined : shown?.to}
          missingText={t(step === "openEnd" ? "dataTable.date.noEnd" : "dataTable.date.pickEnd")}
          isActive={picksEnd}
          isPreview={step === "previewing"}
          onPick={onPickEnd}
        />
      </div>
      <WindowSummary
        step={step}
        dayCount={preview === undefined ? 0 : countInclusiveCalendarDays(preview.from, preview.to)}
      />
    </div>
  );
}

function WindowEndButton({
  label,
  day,
  missingText,
  isActive,
  isPreview = false,
  onPick,
}: {
  readonly label: string;
  readonly day: Date | undefined;
  readonly missingText: string;
  readonly isActive: boolean;
  readonly isPreview?: boolean;
  readonly onPick: () => void;
}) {
  const formatting = useLocaleFormatting();
  return (
    <button
      type="button"
      className={cn(
        "flex flex-col rounded-md border px-2.5 py-1.5 text-left transition-colors motion-reduce:transition-none",
        isActive ? "border-primary bg-card ring-2 ring-primary/20" : "border-border bg-card hover:bg-muted/40",
      )}
      onClick={onPick}
    >
      <span
        className={cn(
          "text-[10px] font-semibold tracking-wider uppercase",
          isActive ? "text-primary" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
      <span
        className={cn(
          "text-xs tabular-nums text-muted-foreground",
          day !== undefined && "font-semibold text-foreground",
          isPreview && "text-primary",
        )}
      >
        {day === undefined ? missingText : formatShortCalendarDate(day, formatting)}
      </span>
    </button>
  );
}

function WindowSummary({ step, dayCount }: { readonly step: WindowStep; readonly dayCount: number }) {
  const isOpenEnded = step === "openStart" || step === "openEnd";
  return (
    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
      <span className="truncate">
        <WindowCue step={step} dayCount={dayCount} />
      </span>
      <span
        className={cn(
          "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums",
          dayCount > 0 || isOpenEnded ? "bg-primary/15 text-primary" : "bg-muted font-medium text-muted-foreground",
        )}
      >
        <WindowBadge step={step} dayCount={dayCount} />
      </span>
    </div>
  );
}

function WindowCue({ step, dayCount }: { readonly step: WindowStep; readonly dayCount: number }) {
  const t = useDataTableCopy();
  switch (step) {
    case "pickingStart":
      return t("dataTable.date.stepPickStart");
    case "pickingEnd":
      return t("dataTable.date.stepPickEnd");
    case "previewing":
      return t("dataTable.date.clickToSetWindow", {}, dayCount);
    case "openStart":
    case "openEnd":
      return t("dataTable.date.openWindowCue");
    case "ready":
      return t("dataTable.date.windowReady", {}, dayCount);
  }
}

function WindowBadge({ step, dayCount }: { readonly step: WindowStep; readonly dayCount: number }) {
  const t = useDataTableCopy();
  if (dayCount > 0) return t("dataTable.date.dayCount", {}, dayCount);
  if (step === "openEnd") return t("dataTable.date.onOrAfter");
  if (step === "openStart") return t("dataTable.date.onOrBefore");
  return t("dataTable.date.noDates");
}
