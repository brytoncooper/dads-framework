/**
 * Readers for compiled authorization SQL used by plan-shape assertions. They
 * match loosely (`=`, `IN`, `= ANY`) so a fix may choose its own syntax.
 */

/** Replaces `$N` placeholders with SQL literals so assertions can name values. */
export function inlineParams(text: string, values: readonly unknown[]): string {
  return text.replace(/\$(\d+)/g, (placeholder, digits: string) => {
    const value = values[Number(digits) - 1];
    if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
    if (Array.isArray(value)) return `'{${boundStrings(value).join(",")}}'`;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return placeholder;
  });
}

/** Every string bound as a parameter, with array parameters flattened. */
export function boundStrings(values: readonly unknown[]): readonly string[] {
  return values.flatMap((value) => {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
    return [];
  });
}

/** The innermost parenthesised group around the first occurrence of `needle`. */
export function groupAround(text: string, needle: string): string | undefined {
  const at = text.indexOf(needle);
  if (at === -1) return undefined;
  return balancedGroup(text, text.lastIndexOf("(", at));
}

/** The body of the parenthesised group that opens at `text[open]`. */
function balancedGroup(text: string, open: number): string {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (depth === 0) return text.slice(open + 1, index);
  }
  throw new Error("Unbalanced SQL parentheses");
}

/** `name AS [MATERIALIZED] (body)` CTEs whose name starts with `prefix`. */
export function namedCtes(sql: string, prefix: string): readonly { readonly name: string; readonly body: string }[] {
  const pattern = new RegExp(`(${prefix}\\w*)(\\([^)]*\\))?\\s+AS\\s+(MATERIALIZED\\s+)?\\(`, "g");
  return [...sql.matchAll(pattern)].map((match) => ({
    name: match[1] ?? prefix,
    body: balancedGroup(sql, match.index + match[0].length - 1),
  }));
}

/** Bodies of `CROSS JOIN LATERAL (...)` probes that read the relationship table as `alias`. */
export function tupleHops(sql: string, alias: string): readonly string[] {
  const marker = "CROSS JOIN LATERAL (";
  const hops: string[] = [];
  let from = sql.indexOf(marker);
  while (from !== -1) {
    const body = balancedGroup(sql, from + marker.length - 1);
    if (new RegExp(`FROM\\s+dad_authorization_relationship\\s+${alias}\\b`).test(body)) hops.push(body);
    from = sql.indexOf(marker, from + marker.length);
  }
  return hops;
}

/** True when `column` is constrained by `=`, `IN`, or `= ANY` somewhere in `sql`. */
export function constrains(sql: string, column: string): boolean {
  const escaped = column.replaceAll(".", "\\.");
  return new RegExp(`${escaped}\\s*(=|IN\\b)`, "i").test(sql) || new RegExp(`\\(\\s*${escaped}\\s*,`).test(sql);
}
