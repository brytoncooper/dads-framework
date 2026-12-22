import { z } from "zod";

import type { AnyFilterClause } from "./filter-clauses.js";
import type { FilterClause, FilterFieldMap } from "./filter-field-definitions.js";
import { JOIN_OPERATORS, MAX_FILTER_CLAUSES } from "./filter-operators.js";
import { decodeFilterParamString } from "./filter-wire.js";

type ParsedClauses<TFields extends FilterFieldMap> =
  | { readonly ok: true; readonly clauses: readonly FilterClause<TFields>[] }
  | { readonly ok: false; readonly message: string };

export const filterJoinOperatorSchema = z.enum(JOIN_OPERATORS).meta({
  description: 'How multiple column filters combine ("and" or "or"; defaults to "and")',
});

/**
 * Declare a collection endpoint's filterable columns once.
 *
 * Spread `.queryShape` into `listQuery(...)` to accept the compact `filters`
 * and `joinOperator` query parameters, then hand the validated string to
 * `.parse(...)` for typed clauses.
 */
export function filterSpec<const TFields extends FilterFieldMap>(fields: TFields) {
  const filtersSchema = z
    .string()
    .superRefine((raw, context) => {
      const result = parseClauses(fields, raw);
      if (!result.ok) context.addIssue({ code: "custom", message: result.message });
    })
    .optional()
    .meta({
      description: `Compact column filters (*-separated field[.operator].value). Allowed fields: ${Object.keys(fields).join(", ")}`,
    });

  return {
    fields,
    filtersSchema,
    /** Parse an already-validated `filters` query string into typed clauses. Throws on an invalid one. */
    parse(raw: string | undefined): readonly FilterClause<TFields>[] {
      const result = parseClauses(fields, raw);
      if (!result.ok) throw new Error(result.message);
      return result.clauses;
    },
    queryShape: {
      filters: filtersSchema,
      joinOperator: filterJoinOperatorSchema.optional(),
    },
  };
}

function parseClauses<TFields extends FilterFieldMap>(
  fields: TFields,
  raw: string | undefined,
): ParsedClauses<TFields> {
  const decoded = decodeFilterParamString(raw ?? "");
  if (decoded === null) return { ok: false, message: "Malformed filters query parameter" };
  if (decoded.length > MAX_FILTER_CLAUSES) {
    return { ok: false, message: `At most ${String(MAX_FILTER_CLAUSES)} filter clauses are allowed` };
  }
  const clauses: FilterClause<TFields>[] = [];
  for (const item of decoded) {
    // Own keys only: `constructor` is a name the wire can write, not a column.
    const definition = Object.hasOwn(fields, item.id) ? fields[item.id] : undefined;
    const parsed = definition?.parseClause(item.id, item);
    if (parsed?.ok === false) return parsed;
    if (parsed === undefined || !isClauseOf(fields, parsed.clause)) {
      return { ok: false, message: `Unknown filter field: ${item.id}` };
    }
    clauses.push(parsed.clause);
  }
  return { ok: true, clauses };
}

/** Whether `clause` names one of `fields` and is of the kind that field declares. */
function isClauseOf<TFields extends FilterFieldMap>(
  fields: TFields,
  clause: AnyFilterClause,
): clause is AnyFilterClause & FilterClause<TFields> {
  return Object.hasOwn(fields, clause.field) && fields[clause.field]?.kind === clause.kind;
}
