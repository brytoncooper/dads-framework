/** Every operator a column filter may carry on the wire. */
export const FILTER_OPERATORS = [
  "iLike",
  "notILike",
  "eq",
  "ne",
  "inArray",
  "notInArray",
  "isEmpty",
  "isNotEmpty",
  "lt",
  "lte",
  "gt",
  "gte",
  "isBetween",
  "isRelativeToToday",
] as const;

export type FilterOperator = (typeof FILTER_OPERATORS)[number];

export const JOIN_OPERATORS = ["and", "or"] as const;
export type FilterJoinOperator = (typeof JOIN_OPERATORS)[number];

/** The most clauses one `filters` parameter may carry. */
export const MAX_FILTER_CLAUSES = 20;

export const TEXT_OPERATORS = [
  "iLike",
  "notILike",
  "eq",
  "ne",
  "isEmpty",
  "isNotEmpty",
] as const satisfies readonly FilterOperator[];

/** The operators of a field holding one of a known set: an enum value or an id. */
export const CHOICE_OPERATORS = [
  "eq",
  "ne",
  "inArray",
  "notInArray",
  "isEmpty",
  "isNotEmpty",
] as const satisfies readonly FilterOperator[];

/** The operators of a field whose values have an order: a number or a date. */
export const ORDERED_OPERATORS = [
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "isBetween",
  "isEmpty",
  "isNotEmpty",
] as const satisfies readonly FilterOperator[];

export const BOOLEAN_OPERATORS = ["eq", "ne"] as const satisfies readonly FilterOperator[];

export type TextFilterOperator = (typeof TEXT_OPERATORS)[number];
export type EnumFilterOperator = (typeof CHOICE_OPERATORS)[number];
export type NumberFilterOperator = (typeof ORDERED_OPERATORS)[number];
export type DateFilterOperator = (typeof ORDERED_OPERATORS)[number];
export type BooleanFilterOperator = (typeof BOOLEAN_OPERATORS)[number];

/**
 * Optional per-field operator allowlist: a non-empty list drawn from that
 * field kind's operators, so a text field cannot list a date-only operator.
 */
export type OperatorAllowlist<TOperator extends FilterOperator> = readonly [TOperator, ...TOperator[]];

/**
 * The operator allowlists for filters a data table's column headers write.
 *
 * A header filter's operator rides the table's URL (`name.notILike.acme`), so
 * a client already deployed may send any operator its column variant offers:
 * - `text`: contains, equals, their negations, and the two empty checks.
 * - `choice` (for `filterField.enum` and `filterField.id`): the single-select
 *   and multi-select operators together.
 * - `date`: the date and date-range operators.
 *
 * Each list is every operator of its kind, in the kind's own order, so a field
 * using one accepts exactly what it accepts with no allowlist and keeps the
 * kind's default operator. List fewer only when no deployed client offers the
 * rest: refusing an operator a client sends turns a user's filter into a 400.
 *
 * `isRelativeToToday` is in the wire vocabulary but no field kind reads it, so
 * it is refused everywhere.
 */
export const headerFilterOperators = {
  text: TEXT_OPERATORS,
  choice: CHOICE_OPERATORS,
  date: ORDERED_OPERATORS,
} as const satisfies {
  readonly text: OperatorAllowlist<TextFilterOperator>;
  readonly choice: OperatorAllowlist<EnumFilterOperator>;
  readonly date: OperatorAllowlist<DateFilterOperator>;
};
