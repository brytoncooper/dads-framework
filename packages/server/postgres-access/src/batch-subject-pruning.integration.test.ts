import { startUnmigratedTestPostgres } from "@dads-framework/postgres/testing";
import { expect, it } from "vitest";
import { subjectPruningModel } from "../test-support/subject-pruning-model.js";
import { relationshipSchemaMigration } from "./index.js";
import { readDecisionFlag } from "./postgres-response.js";
import { compileForwardPermission, createForwardContext } from "./policy/compile-forward-policy.js";
import { compilePostgresCheckMany } from "./policy/compile-postgres-policy.js";
import type { NormalizedPermissionCheck } from "./policy/policy-model.js";
import { QueryBuilder } from "./policy/policy-sql.js";

type Edge = readonly [string, string, string, string, string, string?, boolean?];

it("matches inline forward checks for homogeneous and mixed-subject checkMany batches", async () => {
  const postgres = await startUnmigratedTestPostgres({ attributed: false });
  try {
    const client = await postgres.pool.connect();
    try {
      await client.query(relationshipSchemaMigration.sql);
      for (const seed of [3, 11, 29, 47, 61, 83]) {
        const namespace = `pruning_${String(seed)}`;
        for (const [kind, id, relation, subjectKind, subjectId, subjectRelation = "", wildcard = false] of randomEdges(
          seed,
        )) {
          await client.query(
            `INSERT INTO dad_authorization_relationship
              (namespace, resource_kind, resource_id, relation, subject_kind, subject_id, subject_relation, subject_is_wildcard)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
            [namespace, kind, id, relation, subjectKind, subjectId, subjectRelation, wildcard],
          );
        }
        for (const batch of [requests(["user"]), requests(["device"]), requests(["user", "device"])]) {
          const many = compilePostgresCheckMany(subjectPruningModel, namespace, batch);
          expect(many.text).toContain("linear_hits_0");
          const rows = (await client.query<{ allowed: unknown }>(many)).rows;
          const expected: boolean[] = [];
          for (const request of batch) {
            const inline = inlineForwardCheck(namespace, request);
            expected.push(readDecisionFlag((await client.query<{ allowed: unknown }>(inline)).rows[0]));
          }
          expect(rows.map((row) => readDecisionFlag(row))).toEqual(expected);
          expect(expected).toContain(true);
        }
      }
    } finally {
      client.release();
    }
  } finally {
    await postgres.stop();
  }
}, 60_000);

/** The unshared forward expression, never the shared point plan under test. */
function inlineForwardCheck(namespace: string, request: NormalizedPermissionCheck) {
  const builder = new QueryBuilder();
  const context = createForwardContext(subjectPruningModel, builder, namespace, {
    type: builder.value(request.subject.type),
    id: builder.value(request.subject.id),
    entity: request.subject.type,
  });
  const expression = compileForwardPermission(
    context,
    {
      type: builder.value(request.resource.type),
      id: builder.value(request.resource.id),
      entity: request.resource.type,
    },
    request.permission,
  );
  return { text: `SELECT (${expression}) AS allowed`, values: builder.values };
}

function requests(subjectTypes: readonly string[]): NormalizedPermissionCheck[] {
  const result: NormalizedPermissionCheck[] = [];
  for (const subjectType of subjectTypes) {
    for (const actor of ["actor_0", "actor_1", "actor_2"]) {
      for (const record of ["record_0", "record_1", "record_2", "record_3", "missing"]) {
        for (const permission of ["wide", "wide", "administer"]) {
          result.push({
            subject: { type: subjectType, id: actor },
            resource: { type: "record", id: record },
            permission,
          });
        }
      }
    }
  }
  return result;
}

function randomEdges(seed: number): readonly Edge[] {
  let state = seed;
  function choose(bound: number) {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  }
  const actor = () => `actor_${String(choose(3))}`;
  const result: Edge[] = [
    ["group", "outer", "member", "group", "inner", "member"],
    ["group", "inner", "member", "user", actor()],
  ];
  for (let index = 0; index < 4; index += 1) {
    const id = String(index);
    const parent = choose(2) === 0 ? (["organization", "org"] as const) : (["facility", "facility"] as const);
    result.push(
      ["organization", `org_${id}`, "admin", "user", actor()],
      ["facility", `facility_${id}`, "admin", "user", actor()],
      ["facility", `facility_${id}`, "reader", "device", actor()],
      ["record", `record_${id}`, "parent", parent[0], `${parent[1]}_${String(choose(4))}`],
      ["record", `record_${id}`, "owner_org", "organization", `org_${String(choose(4))}`],
    );
    const viewer = choose(4);
    if (viewer === 0) result.push(["facility", `facility_${id}`, "viewer", "user", "", "", true]);
    if (viewer === 1) result.push(["facility", `facility_${id}`, "viewer", "group", "outer", "member"]);
    if (viewer === 2) result.push(["facility", `facility_${id}`, "viewer", "user", actor()]);
  }
  return result;
}
