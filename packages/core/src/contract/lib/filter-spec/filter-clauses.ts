/**
 * What a parsed filter is: a field, its kind, and an operand.
 *
 * An operand pairs an operator with the value that operator takes, so a clause
 * narrows on `operator` to exactly the value shape it carries: one value, a
 * list, a range, or none.
 */

/** A range with at least one bound; the other is open when absent. */
export type FilterRangeValue<TValue> = {
  readonly from?: TValue;
  readonly to?: TValue;
};

type ValuelessOperand = { readonly operator: "isEmpty" | "isNotEmpty" };

export type TextOperand =
  { readonly operator: "iLike" | "notILike" | "eq" | "ne"; readonly value: string } | ValuelessOperand;

export type ChoiceOperand<TValue extends string> =
  | { readonly operator: "eq" | "ne"; readonly value: TValue }
  | { readonly operator: "inArray" | "notInArray"; readonly value: readonly TValue[] }
  | ValuelessOperand;

export type OrderedOperand<TValue> =
  | { readonly operator: "eq" | "ne" | "lt" | "lte" | "gt" | "gte"; readonly value: TValue }
  | { readonly operator: "isBetween"; readonly value: FilterRangeValue<TValue> }
  | ValuelessOperand;

export type BooleanOperand = { readonly operator: "eq" | "ne"; readonly value: boolean };

type ClauseOf<TKind extends string, TField extends string, TOperand> = {
  readonly field: TField;
  readonly kind: TKind;
} & TOperand;

export type TextFilterClause<TField extends string = string> = ClauseOf<"text", TField, TextOperand>;

export type EnumFilterClause<TField extends string = string, TValue extends string = string> = ClauseOf<
  "enum",
  TField,
  ChoiceOperand<TValue>
>;

export type IdFilterClause<TField extends string = string, TValue extends string = string> = ClauseOf<
  "id",
  TField,
  ChoiceOperand<TValue>
>;

export type NumberFilterClause<TField extends string = string> = ClauseOf<"number", TField, OrderedOperand<number>>;

export type DateFilterClause<TField extends string = string> = ClauseOf<"date", TField, OrderedOperand<Date>>;

export type BooleanFilterClause<TField extends string = string> = ClauseOf<"boolean", TField, BooleanOperand>;

export type AnyFilterClause<TField extends string = string> =
  | TextFilterClause<TField>
  | EnumFilterClause<TField>
  | IdFilterClause<TField>
  | NumberFilterClause<TField>
  | DateFilterClause<TField>
  | BooleanFilterClause<TField>;
