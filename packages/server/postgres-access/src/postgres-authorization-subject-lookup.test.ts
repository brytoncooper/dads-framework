import { expect, it } from "vitest";
import { layeredModel } from "../test-support/layered-world.js";
import { compileAccessPolicy } from "./compile-access-policy.js";
import { compilePostgresSubjectLookup } from "./policy/compile-subject-lookup.js";
import { PostgresAuthorization } from "./postgres-authorization.js";
import type { PostgresQuery } from "./postgres-types.js";

it("sends lookupSubjects SQL identical to direct compilation, including from transaction-bound copies", async () => {
  const queries: PostgresQuery[] = [];
  const executor = {
    query: (query: PostgresQuery) => {
      queries.push(query);
      return Promise.resolve({ rows: [{ subject_id: "u", is_wildcard: false }], rowCount: 1 });
    },
  };
  const authorization = new PostgresAuthorization({ model: layeredModel, namespace: "ns", executor });
  const compiled = compileAccessPolicy(layeredModel).model;
  const expected: PostgresQuery[] = [];
  for (const [type, permission, id] of [
    ["layered/l6", "view", "r1"],
    ["layered/l3", "edit", "r2"],
    ["layered/l6", "view", "r3"],
  ] as const) {
    for (const target of [authorization, authorization.inTransaction(executor)]) {
      const result = await target.lookupSubjects({ resource: { type, id }, permission, subjectType: "user" });
      expect(result).toEqual({ subjects: ["u"], hasWildcard: false });
      expected.push(
        compilePostgresSubjectLookup(compiled, "ns", { resource: { type, id }, permission, subjectType: "user" }),
      );
    }
  }
  expect(queries.map(({ text, values }) => ({ text, values }))).toEqual(
    expected.map(({ text, values }) => ({ text, values })),
  );
});
