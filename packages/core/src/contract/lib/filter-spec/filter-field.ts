import type { z } from "zod";

import {
  BOOLEAN_OPERATORS,
  CHOICE_OPERATORS,
  ORDERED_OPERATORS,
  TEXT_OPERATORS,
  type BooleanFilterOperator,
  type DateFilterOperator,
  type EnumFilterOperator,
  type NumberFilterOperator,
  type OperatorAllowlist,
  type TextFilterOperator,
} from "./filter-operators.js";
import type {
  BooleanFilterFieldDef,
  DateFilterFieldDef,
  EnumFilterFieldDef,
  FilterParseResult,
  IdFilterFieldDef,
  NumberFilterFieldDef,
  TextFilterFieldDef,
} from "./filter-field-definitions.js";
import type { RawWireFilter } from "./filter-wire.js";
import { defaultOperatorOf, parseWithAllowlist } from "./operator-allowlist.js";
import {
  parseBooleanOperand,
  parseChoiceOperand,
  parseOrderedOperand,
  parseTextOperand,
} from "./parse-filter-operand.js";
import { parseBoolean, parseDate, parseNumber, type Parsed } from "./parse-filter-value.js";

const DEFAULT_TEXT_MAX_LENGTH = 256;

/** Field builders for `filterSpec`. */
export const filterField = {
  text(options?: {
    readonly maxLength?: number;
    readonly operators?: OperatorAllowlist<TextFilterOperator>;
  }): TextFilterFieldDef {
    const maxLength = options?.maxLength ?? DEFAULT_TEXT_MAX_LENGTH;
    const allowed = options?.operators;
    const parseSingle = (raw: string) => (raw.length > 0 && raw.length <= maxLength ? raw : undefined);
    return {
      kind: "text",
      defaultOperator: defaultOperatorOf<TextFilterOperator>("iLike", allowed),
      operators: allowed ?? TEXT_OPERATORS,
      parseSingle,
      parseClause: (field, raw) =>
        clauseFrom(
          parseWithAllowlist(field, raw, allowed, { single: "iLike" }, (effectiveRaw) =>
            parseTextOperand(field, effectiveRaw, parseSingle),
          ),
          (operand) => ({ field, kind: "text", ...operand }),
        ),
    };
  },
  enum<TSchema extends z.ZodType<string>>(
    schema: TSchema,
    options?: { readonly operators?: OperatorAllowlist<EnumFilterOperator> },
  ): EnumFilterFieldDef<z.output<TSchema>> {
    const choice = choiceField(schema, options?.operators);
    return {
      kind: "enum",
      ...choice.field,
      parseClause: (field, raw) =>
        clauseFrom(choice.parseOperand(field, raw), (operand) => ({ field, kind: "enum", ...operand })),
    };
  },
  id<TSchema extends z.ZodType<string>>(
    schema: TSchema,
    options?: { readonly operators?: OperatorAllowlist<EnumFilterOperator> },
  ): IdFilterFieldDef<z.output<TSchema>> {
    const choice = choiceField(schema, options?.operators);
    return {
      kind: "id",
      ...choice.field,
      parseClause: (field, raw) =>
        clauseFrom(choice.parseOperand(field, raw), (operand) => ({ field, kind: "id", ...operand })),
    };
  },
  number(options?: { readonly operators?: OperatorAllowlist<NumberFilterOperator> }): NumberFilterFieldDef {
    const ordered = orderedField(parseNumber, options?.operators);
    return {
      kind: "number",
      ...ordered.field,
      parseClause: (field, raw) =>
        clauseFrom(ordered.parseOperand(field, raw), (operand) => ({ field, kind: "number", ...operand })),
    };
  },
  date(options?: { readonly operators?: OperatorAllowlist<DateFilterOperator> }): DateFilterFieldDef {
    const ordered = orderedField(parseDate, options?.operators);
    return {
      kind: "date",
      ...ordered.field,
      parseClause: (field, raw) =>
        clauseFrom(ordered.parseOperand(field, raw), (operand) => ({ field, kind: "date", ...operand })),
    };
  },
  boolean(options?: { readonly operators?: OperatorAllowlist<BooleanFilterOperator> }): BooleanFilterFieldDef {
    const allowed = options?.operators;
    return {
      kind: "boolean",
      defaultOperator: defaultOperatorOf<BooleanFilterOperator>("eq", allowed),
      operators: allowed ?? BOOLEAN_OPERATORS,
      parseSingle: parseBoolean,
      parseClause: (field, raw) =>
        clauseFrom(
          parseWithAllowlist(field, raw, allowed, { single: "eq" }, (effectiveRaw) =>
            parseBooleanOperand(field, effectiveRaw, parseBoolean),
          ),
          (operand) => ({ field, kind: "boolean", ...operand }),
        ),
    };
  },
};

/** What `enum` and `id` share: one value out of the set a schema accepts. */
function choiceField<TSchema extends z.ZodType<string>>(
  schema: TSchema,
  allowed: OperatorAllowlist<EnumFilterOperator> | undefined,
) {
  const parseSingle = (raw: string): z.output<TSchema> | undefined => schema.safeParse(raw).data;
  return {
    field: {
      defaultOperator: defaultOperatorOf<EnumFilterOperator>("eq", allowed),
      operators: allowed ?? CHOICE_OPERATORS,
      parseSingle,
    },
    parseOperand: (field: string, raw: RawWireFilter) =>
      parseWithAllowlist(field, raw, allowed, { single: "eq", list: "inArray" }, (effectiveRaw) =>
        parseChoiceOperand(field, effectiveRaw, parseSingle),
      ),
  };
}

/** What `number` and `date` share: values that compare and form ranges. */
function orderedField<TValue>(
  parseSingle: (raw: string) => TValue | undefined,
  allowed: OperatorAllowlist<NumberFilterOperator> | undefined,
) {
  return {
    field: {
      defaultOperator: defaultOperatorOf<NumberFilterOperator>("eq", allowed),
      operators: allowed ?? ORDERED_OPERATORS,
      parseSingle,
    },
    parseOperand: (field: string, raw: RawWireFilter) =>
      parseWithAllowlist(field, raw, allowed, { single: "eq", list: "isBetween" }, (effectiveRaw) =>
        parseOrderedOperand(field, effectiveRaw, parseSingle),
      ),
  };
}

function clauseFrom<TOperand, TClause>(
  parsed: Parsed<TOperand>,
  toClause: (operand: TOperand) => TClause,
): FilterParseResult<TClause> {
  return parsed.ok ? { ok: true, clause: toClause(parsed.value) } : parsed;
}
