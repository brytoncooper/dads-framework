import { DayPicker, type PropsBase, type PropsRange } from "@daypicker/react";
import type * as React from "react";

import { calendarClassNames } from "../../../elements/calendar.js";
import { cn } from "../../../elements/index.js";

export type RangeCalendarProps = Omit<
  PropsBase & PropsRange,
  "mode" | "required" | "classNames" | "components" | "formatters"
> & {
  /** Extra classes for the day buttons, over the shared calendar's own. */
  readonly dayButtonClassName?: string;
};

/** The shared month calendar, picking a first and a last day instead of one. */
export function RangeCalendar({
  className,
  dayButtonClassName,
  showOutsideDays = true,
  ...props
}: RangeCalendarProps): React.ReactElement {
  return (
    <DayPicker
      {...props}
      mode="range"
      required={false}
      showOutsideDays={showOutsideDays}
      className={cn("w-fit p-3 [--cell-size:--spacing(8)]", className)}
      classNames={{ ...calendarClassNames, day_button: cn(calendarClassNames.day_button, dayButtonClassName) }}
      data-slot="calendar"
    />
  );
}
