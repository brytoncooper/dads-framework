import type * as React from "react";

import { Calendar } from "../../../elements/calendar.js";
import { RangeCalendar } from "./range-calendar.js";

/** A start/end pair, either end open. */
export type DateRange = {
  from?: Date;
  to?: Date;
};

/** A range with only the ends that are set; an unset end is left out. */
export function dateRange(from: Date | undefined, to: Date | undefined): DateRange {
  return {
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

export type DatePickerProps = {
  readonly selected?: Date | undefined;
  readonly onSelect: (date: Date | undefined) => void;
  /** Names the calendar for assistive technology when `aria-label` does not. */
  readonly label?: string | undefined;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly "aria-label"?: string | undefined;
};

/** Pick one date directly from an inline month calendar. */
export function DatePicker({ selected, onSelect, label, "aria-label": ariaLabel, ...props }: DatePickerProps) {
  const shown = toValidDate(selected);

  return (
    <LabelledCalendar label={ariaLabel ?? label} className={props.className}>
      <Calendar
        autoFocus={props.autoFocus ?? false}
        selected={shown}
        {...(shown === undefined ? {} : { defaultMonth: shown })}
        onSelect={onSelect}
      />
    </LabelledCalendar>
  );
}

export type DateRangePickerProps = {
  readonly selected?: DateRange | undefined;
  readonly onSelect: (range: DateRange | undefined) => void;
  readonly autoFocus?: boolean;
  readonly className?: string;
  readonly "aria-label"?: string | undefined;
};

/** Pick a start and end date directly from an inline month calendar. */
export function DateRangePicker({ selected, onSelect, "aria-label": ariaLabel, ...props }: DateRangePickerProps) {
  const from = toValidDate(selected?.from);
  const to = toValidDate(selected?.to);
  const defaultMonth = from ?? to;

  return (
    <LabelledCalendar label={ariaLabel} className={props.className}>
      <RangeCalendar
        autoFocus={props.autoFocus ?? false}
        selected={defaultMonth === undefined ? undefined : { from, to }}
        {...(defaultMonth === undefined ? {} : { defaultMonth })}
        onSelect={(range, clicked) => {
          // The day picker returns undefined for a click on a range with only
          // an end, which would wipe the filter. Complete the range from the
          // clicked day and that end instead.
          if (from === undefined && to !== undefined) {
            onSelect(completeRangeWithEnd(to, clicked));
            return;
          }
          onSelect(range === undefined ? undefined : dateRange(range.from, range.to));
        }}
      />
    </LabelledCalendar>
  );
}

function LabelledCalendar({
  label,
  className,
  children,
}: {
  readonly label: string | undefined;
  readonly className: string | undefined;
  readonly children: React.ReactNode;
}) {
  return (
    <div role={label === undefined ? undefined : "group"} aria-label={label} className={className}>
      {children}
    </div>
  );
}

/** The day picker throws on an invalid `Date`, so one reads as nothing picked. */
function toValidDate(date: Date | undefined): Date | undefined {
  return date !== undefined && !Number.isNaN(date.getTime()) ? date : undefined;
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function completeRangeWithEnd(to: Date, clicked: Date): DateRange {
  const clickedDay = startOfLocalDay(clicked);
  const toDay = startOfLocalDay(to);
  if (clickedDay < toDay) return { from: clicked, to };
  if (clickedDay > toDay) return { from: to, to: clicked };
  return { from: to, to };
}
