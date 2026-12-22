import type { Column } from "@tanstack/react-table";
import * as React from "react";

import { useDateFilterDraft } from "../../hooks/use-date-filter-draft.js";
import { type DatePreviewRange, toCommittedDateFilterValue, toStartOfDay } from "../../lib/date-filter-draft.js";
import { dateRange } from "../ui/date-picker.js";
import { RangeCalendar } from "../ui/range-calendar.js";
import { DateRangeFilterFooter } from "./data-table-date-range-footer.js";
import { DateFilterModeTabs, SingleDateReadout } from "./data-table-date-range-header.js";
import { DateWindowReadout } from "./data-table-date-window-readout.js";

/**
 * What a date column's header filter popover holds: one day or a first-to-last
 * window, picked on an inline calendar and applied together. Nothing filters
 * until Apply, except Clear on a filter already in force, which lifts it.
 */
export function DateRangeFilterPopoverBody<TData, TValue>({
  column,
  label,
  onClose,
}: {
  readonly column: Column<TData, TValue>;
  readonly label: string;
  readonly onClose: () => void;
}) {
  const { committed, draft, preview, ...edit } = useDateFilterDraft(
    column.getFilterValue(),
    column.columnDef.meta?.dateFilterDefaultMode ?? "window",
  );
  const hasCommitted = committed.from !== undefined || committed.to !== undefined;
  const [month, setMonth] = React.useState<Date>(() => committed.from ?? committed.to ?? new Date());
  const hasDraft = draft.from !== undefined || draft.to !== undefined;

  return (
    <div className="flex w-80 flex-col">
      <div className="flex flex-col gap-2.5 border-b p-3">
        <DateFilterModeTabs mode={draft.mode} onChange={edit.switchMode} />
        {draft.mode === "single" ? (
          <SingleDateReadout picked={draft.from ?? draft.to} />
        ) : (
          <DateWindowReadout draft={draft} preview={preview} onPickStart={edit.clear} onPickEnd={edit.restartFromEnd} />
        )}
      </div>

      <div className="flex justify-center">
        <RangeCalendar
          autoFocus
          month={month}
          onMonthChange={setMonth}
          selected={hasDraft ? { from: draft.from, ...dateRange(undefined, draft.to) } : undefined}
          // The draft owns the selection. Without a handler the picker would keep its own copy instead.
          onSelect={() => undefined}
          onDayClick={(day, modifiers) => {
            if (modifiers["disabled"] !== true) edit.pick(day);
          }}
          onDayMouseEnter={(day, modifiers) => {
            if (modifiers["disabled"] !== true) edit.hover(day);
          }}
          onDayMouseLeave={() => {
            edit.hover(undefined);
          }}
          modifiers={readPreviewModifiers(draft.from, preview)}
          modifiersClassNames={PREVIEW_CLASS_NAMES}
          className="p-3 [--cell-size:2.4rem]"
          dayButtonClassName="in-[.range-middle]:in-data-selected:bg-primary/15 in-[.range-middle]:in-data-selected:text-foreground"
        />
      </div>

      <DateRangeFilterFooter
        draft={draft}
        hasCommitted={hasCommitted}
        label={label}
        onClear={() => {
          edit.clear();
          if (!hasCommitted) return;
          column.setFilterValue(undefined);
          onClose();
        }}
        onCancel={onClose}
        onApply={() => {
          column.setFilterValue(toCommittedDateFilterValue(draft));
          onClose();
        }}
      />
    </div>
  );
}

const PREVIEW_CLASS_NAMES = {
  previewMiddle:
    "[&>button]:rounded-none [&>button]:bg-primary/10 [&>button]:border-y [&>button]:border-dashed [&>button]:border-primary/45",
  previewEnd:
    "[&>button]:bg-primary/20 [&>button]:text-primary [&>button]:font-semibold [&>button]:border [&>button]:border-dashed [&>button]:border-primary",
};

/**
 * Which days the calendar draws as the hovered window: the days between, and
 * the hovered day itself, which is whichever end is not the day already picked.
 */
function readPreviewModifiers(picked: Date | undefined, preview: DatePreviewRange | undefined) {
  if (preview?.isPreview !== true) return {};
  const start = toStartOfDay(preview.from).getTime();
  const end = toStartOfDay(preview.to).getTime();
  const hovered = picked !== undefined && toStartOfDay(picked).getTime() === start ? end : start;
  return {
    previewMiddle: (day: Date) => {
      const time = toStartOfDay(day).getTime();
      return time > start && time < end;
    },
    previewEnd: (day: Date) => toStartOfDay(day).getTime() === hovered,
  };
}
