import * as React from "react";

import { cn } from "../../../elements/index.js";

import { Input } from "./input.js";
import { Label } from "./label.js";

/** Two calendar days, `YYYY-MM-DD`; either may be blank while typing. */
type DateRange = { readonly start: string; readonly end: string };

type DateRangeFieldProps = {
  /** The range's name, read to screen readers: "Date Range". */
  readonly label: string;
  /** The visible label above each day: "Start Date", "End Date". */
  readonly startLabel: string;
  readonly endLabel: string;
  readonly value: DateRange;
  readonly onChange: (value: DateRange) => void;
  readonly invalid?: boolean;
  /** The id of the message that explains an invalid range. */
  readonly errorId?: string;
  readonly disabled?: boolean;
  readonly className?: string;
};

/**
 * A start day and an end day side by side, each with its own visible
 * label, so nobody mistakes one for the other. Neither day limits what
 * the other can pick: a reversed range is allowed here and the caller
 * explains it through `invalid` and `errorId`, instead of the browser
 * silently greying out days.
 */
function DateRangeField({
  label,
  startLabel,
  endLabel,
  value,
  onChange,
  invalid = false,
  errorId,
  disabled = false,
  className,
}: DateRangeFieldProps) {
  const groupLabelId = React.useId();
  const startId = React.useId();
  const endId = React.useId();

  return (
    <div
      role="group"
      aria-labelledby={groupLabelId}
      aria-invalid={invalid || undefined}
      aria-describedby={errorId}
      data-slot="date-range-field"
      className={cn("grid min-w-0 grid-cols-2 gap-3", className)}
    >
      <span id={groupLabelId} className="sr-only">
        {label}
      </span>
      <div className="flex min-w-0 flex-col gap-2">
        <Label htmlFor={startId}>{startLabel}</Label>
        <Input
          id={startId}
          type="date"
          aria-invalid={invalid || undefined}
          aria-describedby={errorId}
          disabled={disabled}
          value={value.start}
          onChange={(event) => {
            onChange({ ...value, start: event.target.value });
          }}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <Label htmlFor={endId}>{endLabel}</Label>
        <Input
          id={endId}
          type="date"
          aria-invalid={invalid || undefined}
          aria-describedby={errorId}
          disabled={disabled}
          value={value.end}
          onChange={(event) => {
            onChange({ ...value, end: event.target.value });
          }}
        />
      </div>
    </div>
  );
}

export { DateRangeField, type DateRange, type DateRangeFieldProps };
