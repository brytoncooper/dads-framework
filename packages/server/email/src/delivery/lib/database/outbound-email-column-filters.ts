/** The columns of the outbox log a caller may filter on, declared once. */
import type { SQL } from "drizzle-orm";
import { z } from "zod";

import { filterField, filterSpec, type FilterClause, type FilterJoinOperator } from "@dads-framework/core/contract";

import { OUTBOUND_EMAIL_STATUS_VALUES } from "../outbound-email-status.js";

/** Spread `.queryShape` into a list contract, then `.parse()` its `filters`. */
export const outboundEmailColumnFilters = filterSpec({
  templateName: filterField.text(),
  status: filterField.enum(z.enum(OUTBOUND_EMAIL_STATUS_VALUES)),
  createdAt: filterField.date(),
  sendAt: filterField.date(),
  sentAt: filterField.date(),
});

export type OutboundEmailFilterClause = FilterClause<typeof outboundEmailColumnFilters.fields>;

/**
 * Parsed clauses, or a condition on the `outboundEmail` table that the caller
 * compiled itself — for a wire vocabulary or a date meaning of its own.
 */
export type OutboundEmailColumnFilter =
  | SQL
  | {
      readonly clauses: readonly OutboundEmailFilterClause[];
      readonly joinOperator?: FilterJoinOperator | undefined;
    };
