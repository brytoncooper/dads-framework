import { describe, expect, it, vi } from "vitest";
import { layeredModel } from "../test-support/layered-world.js";
import { makeChain } from "../test-support/benchmark-chain.js";
import { compileLinearCheck } from "./policy/compile-linear-check.js";
import { compilePostgresFilter, validatePostgresFilterQuery } from "./policy/compile-filter.js";
import { resolvePostgresFilter } from "./policy/resolve-filter.js";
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

  it("sends linear checks identical to direct compilation through queryCheck", async () => {
    const chain = makeChain(6, 1).model;
    const queries: PostgresQuery[] = [];
    const executor: PostgresAccessExecutor = {
      query: () => Promise.reject(new Error("unexpected ordinary query")),
      queryCheck: (query) => {
        queries.push(query);
        return Promise.resolve({ rows: [{ allowed: true }], rowCount: 1 });
      },
    };
    const authorization = new PostgresAuthorization({ model: chain, namespace: "ns", executor });
    const compiled = compileAccessPolicy(chain).model;
    const expected: PostgresQuery[] = [];
    for (const id of ["a", "b"]) {
      const check = {
        subject: { type: "user", id },
        resource: { type: "benchmark/level_6", id: `r-${id}` },
        permission: "view",
      };
      expect(await authorization.check(check)).toBe(true);
      const linear = compileLinearCheck(compiled, "ns", check);
      if (linear === undefined) throw new Error("Expected a linear check");
      expected.push(linear);
    }
    expect(queries.map(({ text, values }) => ({ text, values }))).toEqual(
      expected.map(({ text, values }) => ({ text, values })),
    );
  });

  it("resolves filters exactly like resolvePostgresFilter and compiles filters like direct compilation", async () => {
    const rows = [
      { branch: 0, resource_id: "x" },
      { branch: 1, resource_id: "y" },
    ];
    const executor: PostgresAccessExecutor = {
      query: () => Promise.resolve({ rows, rowCount: rows.length }),
    };
    const authorization = new PostgresAuthorization({ model, namespace: "ns", executor });
    const compiled = compileAccessPolicy(model).model;
    for (const scopeColumns of [{ a: "d.a_id", b: "d.b_id" }, undefined]) {
      for (const id of ["u1", "u2"]) {
        const subject = { type: "user", id };
        const query = {
          subject,
          resourceType: "layered/l6",
          permission: "view",
          idColumn: "d.id",
          ...(scopeColumns ? { scopeColumns } : {}),
        };
        const validated = validatePostgresFilterQuery(query, compiled);
        const request = { subject, resourceType: "layered/l6", permission: "view" };
        const direct = await resolvePostgresFilter(
          compiled,
          "ns",
          request,
          validated,
          () => Promise.resolve(rows),
          () => compilePostgresFilter(compiled, "ns", request, validated),
        );
        // This plan is too large to resolve; a scoped filter then falls back to a
        // per-candidate check instead of dropping scopeColumns for a shared set.
        if (scopeColumns !== undefined) expect(direct.sql).toContain("(d.id)::text AS resource_id");
        expect(await authorization.resolveFilter(query)).toEqual(direct);
        expect(authorization.compileFilter(query)).toEqual(compilePostgresFilter(compiled, "ns", request, validated));
      }
    }
  });
});
