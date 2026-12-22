import type { ColumnFiltersState } from "@tanstack/react-table";

import { getDefaultFilterOperator, getFilterOperators } from "./data-table.js";
import type { ExtendedColumnFilter, FilterOperator, FilterVariant } from "./data-table-types.js";
import { fromEmptyChoiceTableValue } from "./empty-choice.js";
import type { FilterParamItem } from "./filter-param.js";
import { isKnownColumnId } from "./parsers.js";

/** Variants whose control offers a set of choices, so their value is a list. */
const LIST_VALUE_VARIANTS: ReadonlySet<FilterVariant> = new Set(["select", "multiSelect", "range", "dateRange"]);

/** Operators whose value is a list or range rather than one scalar. */
const LIST_VALUED_OPERATORS: readonly FilterOperator[] = ["inArray", "notInArray", "isBetween"];

/** Operators that take no value, so a value is never meant for them. */
const VALUELESS_OPERATORS: readonly FilterOperator[] = ["isEmpty", "isNotEmpty"];

/** The list operators a column picks first, ahead of the other list ones. */
const PREFERRED_LIST_OPERATORS: readonly FilterOperator[] = ["inArray", "isBetween"];

/** What each column's `meta.operators` allows; columns that set none are absent. */
export type ColumnOperators = ReadonlyMap<string, readonly FilterOperator[]>;

/**
 * Put a URL's filters back together as the table's own filters.
 *
 * The URL carries only what a reader chose — which column, what value, and an
 * operator when it was not the obvious one. Everything else is a fact about
 * the column, so it comes from the column: the variant decides which control
 * renders and whether the value is a list, and the variant's first operator is
 * what "no operator" meant — unless the column limits its operators, in which
 * case "no operator" means the first allowed one that fits the value. A filter naming a column this table does not have
 * is dropped rather than shown as a control over nothing.
 */
export function toColumnFilters<TData>(
  filters: readonly FilterParamItem[],
  columnVariants: ReadonlyMap<string, FilterVariant>,
  columnOperators: ColumnOperators = new Map(),
): ExtendedColumnFilter<TData>[] {
  const columnFilters: ExtendedColumnFilter<TData>[] = [];
  const usedPerColumn = new Map<string, number>();

  for (const filter of filters) {
    const variant = columnVariants.get(filter.id);
    if (variant === undefined) continue;
    if (!isKnownColumnId<TData>(filter.id, columnVariants)) continue;

    const used = usedPerColumn.get(filter.id) ?? 0;
    usedPerColumn.set(filter.id, used + 1);

    columnFilters.push({
      id: filter.id,
      value: matchValueToVariant(filter.value, variant),
      variant,
      operator: filter.operator ?? defaultOperatorFor(variant, filter.value, columnOperators.get(filter.id)),
      filterId: used === 0 ? filter.id : `${filter.id}~${used}`,
    });
  }

  return columnFilters;
}

/**
 * Take the table's filters back down to what the URL should say — the column,
 * the value, and the operator only when the column would not have assumed it.
 * Columns with an operator allowlist always write the operator.
 */
export function toUrlFilters<TData>(
  filters: readonly ExtendedColumnFilter<TData>[],
  columnVariants: ReadonlyMap<string, FilterVariant>,
  columnOperators: ColumnOperators = new Map(),
): FilterParamItem[] {
  return filters.map((filter) => {
    // A column with an allowlist always names its operator: the server picks
    // its own bare-value operator for those fields, which can differ from ours.
    if (columnOperators.has(filter.id)) {
      return { id: filter.id, operator: filter.operator, value: filter.value };
    }

    const variant = columnVariants.get(filter.id) ?? filter.variant;
    const assumedOperator = defaultOperatorFor(variant, filter.value, columnOperators.get(filter.id));
    if (filter.operator === assumedOperator) {
      return { id: filter.id, value: filter.value };
    }

    return { id: filter.id, operator: filter.operator, value: filter.value };
  });
}

/**
 * The operator a filter with no written operator means. With no allowlist it
 * is the variant's own default. With one, it follows the same rule as the
 * server's allowlisted fields: the variant's default when it is allowed,
 * otherwise the first allowed operator; and a list of values only ever takes
 * a list operator, so it is never paired with a single-value one. A value that
 * is not a list prefers a single-value operator and only falls back to a list
 * operator when the column allows nothing else. A value, single or list,
 * never takes a valueless operator (`isEmpty`, `isNotEmpty`) while the column
 * allows any operator that takes a value.
 */
function defaultOperatorFor(
  variant: FilterVariant,
  value: string | string[],
  allowed: readonly FilterOperator[] | undefined,
): FilterOperator {
  const variantDefault = getDefaultFilterOperator(variant);
  if (allowed === undefined) return variantDefault;

  const candidates = readCandidateOperators(variant, allowed);
  const listOperator = isListOfValues(value) ? pickListOperator(candidates) : undefined;
  return listOperator ?? pickSingleValueOperator(candidates, variantDefault);
}

/** The allowed operators this variant offers, valueless ones only when there is nothing else. */
function readCandidateOperators(variant: FilterVariant, allowed: readonly FilterOperator[]): readonly FilterOperator[] {
  const offered = getFilterOperators(variant, allowed).map((operator) => operator.value);
  const offeredAllowed = allowed.filter((operator) => offered.includes(operator));
  const valueTaking = offeredAllowed.filter((operator) => !VALUELESS_OPERATORS.includes(operator));
  return valueTaking.length > 0 ? valueTaking : offeredAllowed;
}

function pickListOperator(candidates: readonly FilterOperator[]): FilterOperator | undefined {
  const listOperators = candidates.filter((operator) => LIST_VALUED_OPERATORS.includes(operator));
  return PREFERRED_LIST_OPERATORS.find((operator) => listOperators.includes(operator)) ?? listOperators[0];
}

function pickSingleValueOperator(
  candidates: readonly FilterOperator[],
  variantDefault: FilterOperator,
): FilterOperator {
  const singleValueOperators = candidates.filter((operator) => !LIST_VALUED_OPERATORS.includes(operator));
  if (singleValueOperators.includes(variantDefault)) return variantDefault;
  return singleValueOperators[0] ?? candidates[0] ?? variantDefault;
}

/**
 * A URL writes one value as plain text and only several as a list, so only
 * several values count as a list here.
 */
function isListOfValues(value: string | string[]): boolean {
  return Array.isArray(value) && value.length > 1;
}

function matchValueToVariant(value: string | string[], variant: FilterVariant): string | string[] {
  const values = Array.isArray(value) ? value : [value];
  if (LIST_VALUE_VARIANTS.has(variant)) return values;

  return values[0] ?? "";
}

/**
 * Fold TanStack's `{ id, value }` column filters back into the richer filter
 * items the table works in, keeping the operator each filter already had —
 * the toolbar controls change values, never operators. A filter the controls
 * just added has no operator yet, so it gets the column's UI default (the one
 * the filter menu gives a new filter), not whatever a bare URL value would
 * mean. The one exception is an empty-choice column, whose empty choice is the
 * `isEmpty` operator.
 */
export function mergeColumnFilters<TData>(
  columnFilters: ColumnFiltersState,
  previous: ExtendedColumnFilter<TData>[],
  columnVariants: ReadonlyMap<string, FilterVariant>,
  columnOperators: ColumnOperators,
  emptyChoiceColumnIds: ReadonlySet<string>,
): ExtendedColumnFilter<TData>[] {
  const previousById = new Map<string, ExtendedColumnFilter<TData>>(previous.map((filter) => [filter.id, filter]));

  return toColumnFilters<TData>(
    columnFilters.flatMap((columnFilter) => {
      const value = toFilterValue(columnFilter.value);
      if (value === undefined) return [];
      const operator =
        previousById.get(columnFilter.id)?.operator ??
        defaultOperatorForNewFilter(columnVariants.get(columnFilter.id), value, columnOperators.get(columnFilter.id));

      if (emptyChoiceColumnIds.has(columnFilter.id)) {
        return [
          {
            id: columnFilter.id,
            ...fromEmptyChoiceTableValue(value, operator),
          },
        ];
      }
      return [{ id: columnFilter.id, operator, value }];
    }),
    columnVariants,
    columnOperators,
  );
}

function defaultOperatorForNewFilter(
  variant: FilterVariant | undefined,
  value: string | string[],
  allowed: readonly FilterOperator[] | undefined,
): FilterOperator | undefined {
  if (variant === undefined) return undefined;
  // A multi-select's one picked choice is still a list, so it keeps the
  // menu's list operator rather than being read as a lone value.
  if (variant === "multiSelect") return getDefaultFilterOperator(variant, allowed);
  return defaultOperatorFor(variant, value, allowed);
}

function toFilterValue(value: unknown): string | string[] | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return value.toString();
  if (!Array.isArray(value)) return undefined;

  return value.flatMap((item) => {
    if (typeof item === "string") return item;
    if (typeof item === "number") return item.toString();
    return [];
  });
}
