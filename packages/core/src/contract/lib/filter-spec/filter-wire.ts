/**
 * The compact `filters` query parameter: `*`-separated filters, each
 * `field[.operator].value[,value]`, with `\` escaping any separator.
 */
import { FILTER_OPERATORS, type FilterOperator } from "./filter-operators.js";

const FILTER_SEPARATOR = "*";
const FIELD_SEPARATOR = ".";
const VALUE_SEPARATOR = ",";
const ESCAPE = "\\";

/** One filter as it was written, before any field has judged it. */
export type RawWireFilter = {
  readonly id: string;
  /** Absent when the wire wrote a bare value. */
  readonly operator?: FilterOperator;
  readonly value: string | readonly string[];
};

/**
 * Splits a `filters` parameter into its written filters, or returns `null`
 * when one of them has no field or no value.
 */
export function decodeFilterParamString(raw: string): readonly RawWireFilter[] | null {
  if (raw === "") return [];
  const result: RawWireFilter[] = [];
  for (const token of splitUnescaped(raw, FILTER_SEPARATOR)) {
    const decoded = decodeWireToken(token);
    if (decoded === undefined) return null;
    result.push(decoded);
  }
  return result;
}

function decodeWireToken(token: string): RawWireFilter | undefined {
  const [rawId, second, ...rest] = splitUnescaped(token, FIELD_SEPARATOR);
  if (rawId === undefined || rawId === "" || second === undefined) return undefined;

  const id = unescapeWire(rawId);
  if (rest.length === 0 && (second === "isEmpty" || second === "isNotEmpty")) {
    return { id, operator: second, value: "" };
  }
  // With nothing after it, an operator's name is a value: `name.ne` looks for "ne".
  if (rest.length > 0 && isFilterOperator(second)) {
    return { id, operator: second, value: decodeWireValues(rest) };
  }
  return { id, value: decodeWireValues([second, ...rest]) };
}

function decodeWireValues(pieces: readonly string[]): string | readonly string[] {
  const values = splitUnescaped(pieces.join(FIELD_SEPARATOR), VALUE_SEPARATOR).map(unescapeWire);
  return values.length > 1 ? values : (values[0] ?? "");
}

function isFilterOperator(value: string): value is FilterOperator {
  return FILTER_OPERATORS.some((operator) => operator === value);
}

function unescapeWire(value: string): string {
  return value.replace(/\\(.)/g, "$1");
}

/** Splits on `separator`, leaving escape sequences intact for a later pass. */
function splitUnescaped(text: string, separator: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  let escaped = false;
  for (const character of text) {
    if (!escaped && character === separator) {
      pieces.push(piece);
      piece = "";
      continue;
    }
    piece += character;
    escaped = !escaped && character === ESCAPE;
  }
  pieces.push(piece);
  return pieces;
}
