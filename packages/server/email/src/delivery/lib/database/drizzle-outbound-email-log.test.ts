/** What `list` asks Postgres, captured from the driver without a database. */
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import { DrizzleOutboundEmailLog, type OutboundEmailLogQuery } from "./drizzle-outbound-email-log.js";
import { outboundEmailColumnFilters } from "./outbound-email-column-filters.js";

async function queriesOf(query: OutboundEmailLogQuery) {
  const queries: { readonly sql: string; readonly params: readonly unknown[] }[] = [];
  // The pool drizzle builds for itself never connects: its one method used here is replaced.
  const db = drizzle({
    connection: {},
    logger: { logQuery: (sql, params) => void queries.push({ sql, params }) },
  });
  Object.assign(db.$client, { query: () => Promise.resolve({ rows: [] }) });
  await new DrizzleOutboundEmailLog(db).list(query);
  return queries;
}

describe("DrizzleOutboundEmailLog.list", () => {
  it("has no condition without a search or a filter", async () => {
    const queries = await queriesOf({ offset: 0, limit: 25 });

    expect(queries).toHaveLength(2);
    for (const { sql } of queries) expect(sql).not.toContain("where");
  });

  it("narrows the page and its total, keeping an or join inside the recipient search", async () => {
    const clauses = outboundEmailColumnFilters.parse("status.eq.queued*templateName.iLike.ready");

    const queries = await queriesOf({
      recipient: "da%na",
      columnFilter: { clauses, joinOperator: "or" },
      offset: 0,
      limit: 25,
    });

    expect(queries).toHaveLength(2);
    for (const { sql, params } of queries) {
      expect(sql).toMatch(/where \(EXISTS[\s\S]+ and \("outbound_emails"\."status" = \$2 or /);
      expect(params.slice(0, 3)).toEqual(["%da\\%na%", "queued", "%ready%"]);
    }
  });
});
