import type {
  BooleanFilterClause,
  DateFilterClause,
  EnumFilterClause,
  IdFilterClause,
  NumberFilterClause,
  TextFilterClause,
} from "./filter-clauses.js";
import type {
  BooleanFilterOperator,
  DateFilterOperator,
  EnumFilterOperator,
  FilterOperator,
  NumberFilterOperator,
  TextFilterOperator,
} from "./filter-operators.js";
import type { RawWireFilter } from "./filter-wire.js";

/** One wire filter read as a typed clause, or the reason it was refused. */
export type FilterParseResult<TClause> =
  { readonly ok: true; readonly clause: TClause } | { readonly ok: false; readonly message: string };

type FieldDef<TKind extends string, TOperator extends FilterOperator, TValue> = {
  readonly kind: TKind;
  /** The operator a bare value gets when the wire writes none. */
  readonly defaultOperator: TOperator;
  readonly operators: readonly TOperator[];
  readonly parseSingle: (raw: string) => TValue | undefined;
};

export type TextFilterFieldDef = FieldDef<"text", TextFilterOperator, string> & {
  readonly parseClause: <TField extends string>(
    field: TField,
    raw: RawWireFilter,
  ) => FilterParseResult<TextFilterClause<TField>>;
};

export type EnumFilterFieldDef<TValue extends string = string> = FieldDef<"enum", EnumFilterOperator, TValue> & {
  readonly parseClause: <TField extends string>(
    field: TField,
    raw: RawWireFilter,
  ) => FilterParseResult<EnumFilterClause<TField, TValue>>;
};

export type IdFilterFieldDef<TValue extends string = string> = FieldDef<"id", EnumFilterOperator, TValue> & {
  readonly parseClause: <TField extends string>(
    field: TField,
    raw: RawWireFilter,
  ) => FilterParseResult<IdFilterClause<TField, TValue>>;
};

export type NumberFilterFieldDef = FieldDef<"number", NumberFilterOperator, number> & {
  readonly parseClause: <TField extends string>(
    field: TField,
    raw: RawWireFilter,
  ) => FilterParseResult<NumberFilterClause<TField>>;
};

export type DateFilterFieldDef = FieldDef<"date", DateFilterOperator, Date> & {
  readonly parseClause: <TField extends string>(
    field: TField,
    raw: RawWireFilter,
  ) => FilterParseResult<DateFilterClause<TField>>;
};

export type BooleanFilterFieldDef = FieldDef<"boolean", BooleanFilterOperator, boolean> & {
  readonly parseClause: <TField extends string>(
    field: TField,
    raw: RawWireFilter,
  ) => FilterParseResult<BooleanFilterClause<TField>>;
};

export type AnyFilterFieldDef =
  | TextFilterFieldDef
  | EnumFilterFieldDef
  | IdFilterFieldDef
  | NumberFilterFieldDef
  | DateFilterFieldDef
  | BooleanFilterFieldDef;

export type FilterFieldMap = Readonly<Record<string, AnyFilterFieldDef>>;

export type FilterClauseForField<
  TField extends string,
  TDef extends AnyFilterFieldDef,
> = TDef extends TextFilterFieldDef
  ? TextFilterClause<TField>
  : TDef extends EnumFilterFieldDef<infer TValue>
    ? EnumFilterClause<TField, TValue>
    : TDef extends IdFilterFieldDef<infer TValue>
      ? IdFilterClause<TField, TValue>
      : TDef extends NumberFilterFieldDef
        ? NumberFilterClause<TField>
        : TDef extends DateFilterFieldDef
          ? DateFilterClause<TField>
          : TDef extends BooleanFilterFieldDef
            ? BooleanFilterClause<TField>
            : never;

/** Every clause a spec's fields can produce, discriminated by `field`. */
export type FilterClause<TFields extends FilterFieldMap> = {
  [K in Extract<keyof TFields, string>]: FilterClauseForField<K, TFields[K]>;
}[Extract<keyof TFields, string>];
