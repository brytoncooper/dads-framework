import type { FilterOperator } from "./data-table-types.js";

/**
 * What the empty choice is called inside the table's own column-filter
 * state, where every choice is a string value. It never reaches the URL or
 * the server: there it is spelled as the `isEmpty` operator. The leading NUL
 * keeps it from ever matching a real option value.
 */
export const EMPTY_CHOICE_VALUE = "\u0000empty";

/**
 * The next selection after the reader presses one choice in a multi-select
 * that offers an empty choice.
 *
 * The filter grammar gives each column one operator, so "has none" (`isEmpty`)
 * and "is one of these" (`inArray`) cannot ride in the same clause. The two
 * are therefore exclusive: pressing the empty choice replaces the values, and
 * pressing a value replaces the empty choice. The popover says so in a helper
 * line, so nothing is dropped behind the reader's back.
 */
export function toggleEmptyChoiceSelection(selected: readonly string[], pressed: string): string[] {
  if (pressed === EMPTY_CHOICE_VALUE) {
    return selected.includes(EMPTY_CHOICE_VALUE) ? [] : [EMPTY_CHOICE_VALUE];
  }

  const values = selected.filter((value) => value !== EMPTY_CHOICE_VALUE);
  return values.includes(pressed) ? values.filter((value) => value !== pressed) : [...values, pressed];
}

/**
 * The column-filter value the popover reads for a filter on an empty-choice
 * column: an `isEmpty` filter reads as the empty choice being checked.
 */
export function toEmptyChoiceTableValue(filter: {
  readonly operator: FilterOperator;
  readonly value: string | string[];
}): string | string[] {
  return filter.operator === "isEmpty" ? [EMPTY_CHOICE_VALUE] : filter.value;
}

/**
 * A column-filter value from an empty-choice column on its way back to a
 * filter: the empty choice alone becomes `isEmpty`, and values after an
 * `isEmpty` go back to the column's default operator.
 *
 * The popover never produces the empty choice together with values (see
 * `toggleEmptyChoiceSelection`). A caller that sets both anyway gets the
 * values; the stand-in string itself is never sent anywhere.
 */
export function fromEmptyChoiceTableValue(
  value: string | string[],
  previousOperator: FilterOperator | undefined,
): { operator: FilterOperator | undefined; value: string | string[] } {
  const values = Array.isArray(value) ? value : [value];
  const realValues = values.filter((item) => item !== EMPTY_CHOICE_VALUE);

  if (realValues.length === 0 && values.length > 0) {
    return { operator: "isEmpty", value: "" };
  }

  const operator = previousOperator === "isEmpty" ? undefined : previousOperator;
  return { operator, value: Array.isArray(value) ? realValues : value };
}
