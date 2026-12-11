import { describe, expect, it, vi } from "vitest";
import { layeredModel } from "../test-support/layered-world.js";
import { compileAccessPolicy } from "./compile-access-policy.js";
import type * as AccessPolicyModule from "./compile-access-policy.js";
import type * as PostgresPolicyModule from "./policy/compile-postgres-policy.js";
import { PostgresAuthorization } from "./postgres-authorization.js";
import type { PostgresAccessExecutor } from "./postgres-options.js";
import type { PostgresQuery } from "./postgres-types.js";
import {
  compilePostgresCheck,
  compilePostgresCheckMany,
  compilePostgresLookup,
} from "./policy/compile-postgres-policy.js";

const counts = vi.hoisted(() => ({ policies: 0, checks: 0 }));

vi.mock("./compile-access-policy.js", async (importOriginal) => {
  const original = await importOriginal<typeof AccessPolicyModule>();
  return {
    ...original,
    compileAccessPolicy: (...args: Parameters<typeof original.compileAccessPolicy>) => {
      counts.policies += 1;
      return original.compileAccessPolicy(...args);
    },
  };
});

vi.mock("./policy/compile-postgres-policy.js", async (importOriginal) => {
  const original = await importOriginal<typeof PostgresPolicyModule>();
  return {
    ...original,
    compilePostgresCheck: (...args: Parameters<typeof original.compilePostgresCheck>) => {
      counts.checks += 1;
      return original.compilePostgresCheck(...args);
    },
  };
});

const model = layeredModel;

function recordingExecutor(queries: PostgresQuery[]): PostgresAccessExecutor {
  return {
    query: (query) => {
      queries.push(query);
      const batch = query.values?.find((value) => Array.isArray(value));
      const count = query.text.includes("ordinal") && Array.isArray(batch) ? batch.length : 1;
      const rows = Array.from({ length: count }, (_, ordinal) => ({ ordinal, allowed: true, resource_id: "x" }));
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  };
}

describe("PostgresAuthorization query templates", () => {
  it("compiles the policy and each check shape once across transaction-bound copies", async () => {
    const queries: PostgresQuery[] = [];
    const executor = recordingExecutor(queries);
    const policiesBefore = counts.policies;
    const authorization = new PostgresAuthorization({ model, namespace: "ns", executor });
    const checksBefore = counts.checks;
    const resource = { type: "layered/l6", id: "r1" };
    await authorization.check({ subject: { type: "user", id: "a" }, resource, permission: "view" });
    expect(counts.checks - checksBefore).toBe(2);
    for (const id of ["b", "c", "d"]) {
      await authorization
        .inTransaction(executor)
        .check({ subject: { type: "user", id }, resource, permission: "view" });
    }
    expect(counts.checks - checksBefore).toBe(2);
    expect(counts.policies - policiesBefore).toBe(1);
    await authorization.check({ subject: { type: "user", id: "e" }, resource, permission: "edit" });
    expect(counts.checks - checksBefore).toBe(4);
  });

  it("sends the same SQL and parameters as direct compilation", async () => {
    const queries: PostgresQuery[] = [];
    const authorization = new PostgresAuthorization({ model, namespace: "ns", executor: recordingExecutor(queries) });
    const compiled = compileAccessPolicy(model).model;
    const expected: PostgresQuery[] = [];
    for (const [type, permission] of [
      ["layered/l6", "view"],
      ["layered/l3", "edit"],
      ["layered/l6", "view"],
    ] as const) {
      for (const id of ["u1", "u2"]) {
        const subject = { type: "user", id };
        const check = { subject, resource: { type, id: `${id}-r` }, permission };
        await authorization.check(check);
        expected.push(compilePostgresCheck(compiled, "ns", check));
        await authorization.lookupResources({ subject, resourceType: type, permission });
        expected.push(compilePostgresLookup(compiled, "ns", { subject, resourceType: type, permission }));
      }
    }
    const batch = ["a", "b", "c"].map((id, index) => ({
      subject: { type: "user", id },
      resource: { type: index === 1 ? "layered/l3" : "layered/l6", id: `r-${id}` },
      permission: "view",
    }));
    await authorization.checkMany(batch);
    await authorization.checkMany(batch.slice(0, 2));
    expected.push(
      compilePostgresCheckMany(compiled, "ns", batch),
      compilePostgresCheckMany(compiled, "ns", batch.slice(0, 2)),
    );
    expect(queries.map(({ text, values }) => ({ text, values }))).toEqual(
      expected.map(({ text, values }) => ({ text, values })),
    );
  });
});
