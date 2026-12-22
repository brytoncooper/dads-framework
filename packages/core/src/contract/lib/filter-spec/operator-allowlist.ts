/** What a field's optional `operators` list accepts, defaults, and refuses. */
import type { FilterOperator, OperatorAllowlist } from "./filter-operators.js";
import type { RawWireFilter } from "./filter-wire.js";
import type { Parsed } from "./parse-filter-value.js";

/** Operators that take no value, so a bare value is never meant for them. */
const VALUELESS_OPERATORS: readonly FilterOperator[] = ["isEmpty", "isNotEmpty"];

/** Operators whose value is a list or range rather than one scalar. */
const LIST_VALUED_OPERATORS: readonly FilterOperator[] = ["inArray", "notInArray", "isBetween"];

/** The operators a kind's parser picks for a bare value: one value, or a list. */
export type BareOperatorDefaults = {
  readonly single: FilterOperator;
  /** Absent for kinds with no list-valued operator (text, boolean). */
  readonly list?: FilterOperator;
};

type Refusal = { readonly ok: false; readonly message: string };

/**
 * The operator a bare value gets on a field: the kind's usual default, or the
 * first listed operator that takes a value when an allowlist leaves that
 * default out. A field listing only valueless operators has no such operator,
 * so it reports its first listed one (a bare value is refused there anyway).
 */
export function defaultOperatorOf<TOperator extends FilterOperator>(
  kindDefault: TOperator,
  allowed: OperatorAllowlist<TOperator> | undefined,
): TOperator {
  if (allowed === undefined || allowed.includes(kindDefault)) return kindDefault;
  return allowed.find(takesValue) ?? allowed[0];
}

/**
 * Without an allowlist this is exactly `parse()`. With one, a filter is
 * refused when its operator is not listed. A bare single value takes the
 * kind's usual default when that is listed, and otherwise the first listed
 * operator that takes a value. A bare list only ever takes a list-valued
 * operator: the kind's list default when listed, else the first listed
 * list-valued operator, else it is refused.
 *
 * Two checks run on purpose. The first refuses a written operator before the
 * value is parsed, so `quantity.lt.abc` reports the unlisted operator instead
 * of a value error. The second covers the operator the parser defaulted itself
 * (`inArray` for a bare list on a field that lists only `eq`), which the wire
 * never spelled out.
 */
export function parseWithAllowlist<TOperand extends { readonly operator: FilterOperator }>(
  field: string,
  raw: RawWireFilter,
  allowed: OperatorAllowlist<FilterOperator> | undefined,
  defaults: BareOperatorDefaults,
  parse: (effectiveRaw: RawWireFilter) => Parsed<TOperand>,
): Parsed<TOperand> {
  if (allowed === undefined) return parse(raw);
  const refusal =
    refuseUnlistedOperator(field, raw.operator, allowed) ?? refuseBareValueWithoutValueOperator(field, raw, allowed);
  if (refusal !== undefined) return refusal;
  const bareOperator = operatorForBareValue(raw, allowed, defaults);
  const parsed = parse(bareOperator === undefined ? raw : { ...raw, operator: bareOperator });
  if (!parsed.ok) return parsed;
  return refuseUnlistedOperator(field, parsed.value.operator, allowed) ?? parsed;
}

function takesValue(operator: FilterOperator): boolean {
  return !VALUELESS_OPERATORS.includes(operator);
}

/** The operator to give a bare value, or undefined to leave it to the parser's own default. */
function operatorForBareValue(
  raw: RawWireFilter,
  allowed: OperatorAllowlist<FilterOperator>,
  defaults: BareOperatorDefaults,
): FilterOperator | undefined {
  if (raw.operator !== undefined) return undefined;
  if (typeof raw.value !== "string" && defaults.list !== undefined) {
    if (allowed.includes(defaults.list)) return undefined;
    return allowed.find((operator) => LIST_VALUED_OPERATORS.includes(operator));
  }
  return allowed.includes(defaults.single) ? undefined : allowed.find(takesValue);
}

function refuseBareValueWithoutValueOperator(
  field: string,
  raw: RawWireFilter,
  allowed: OperatorAllowlist<FilterOperator>,
): Refusal | undefined {
  if (raw.operator !== undefined || allowed.some(takesValue)) return undefined;
  return {
    ok: false,
    message: `Field "${field}" allows only operators that take no value (${allowed.join(", ")}), so a value cannot be given for it. Write the operator without a value, for example "${field}.${allowed[0]}"`,
  };
}

function refuseUnlistedOperator(
  field: string,
  operator: FilterOperator | undefined,
  allowed: OperatorAllowlist<FilterOperator>,
): Refusal | undefined {
  if (operator === undefined || allowed.includes(operator)) return undefined;
  return {
    ok: false,
    message: `Operator "${operator}" is not allowed for field "${field}". Allowed operators: ${allowed.join(", ")}`,
  };
}
