import { describe, expect, it } from "vitest";

import { CheckCrossDomainReferences } from "../../queries/check-cross-domain-references.query.js";
import { checkCrossDomainReferences } from "../check-cross-domain-references.js";

/**
 * What: a statement timeout is only accepted beside a pool that can connect.
 * Why: a bare query client cannot hold a transaction open, so the timeout
 * would be refused at run time by a check that may only run nightly.
 */
describe("statementTimeoutMs types", () => {
  const client = { query: () => Promise.resolve({ rows: [] }) };

  it("takes a bare query client without a timeout", async () => {
    await expect(checkCrossDomainReferences(client, [])).resolves.toEqual([]);
  });

  it("refuses a bare query client with one", async () => {
    // @ts-expect-error a timeout needs a pool that can connect
    const checked = checkCrossDomainReferences(client, [], { statementTimeoutMs: 1 });
    await expect(checked).rejects.toThrow("requires a pool");

    // @ts-expect-error a timeout needs a pool that can connect
    const query = new CheckCrossDomainReferences({ pool: client, references: [], statementTimeoutMs: 1 });
    await expect(query.execute()).rejects.toThrow("requires a pool");
  });
});
