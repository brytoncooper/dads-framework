import { actor, compileAccess, resource } from "@dads-framework/access";
import type { RelationshipFilter, RelationshipWrite, SubjectRef } from "@dads-framework/access/runtime";
import { startUnmigratedTestPostgres, type TestPostgres } from "@dads-framework/postgres/testing";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresAuthorization, preparePostgresChecks, relationshipSchemaMigration } from "./index.js";
import type { PostgresQuery } from "./postgres-types.js";

const user = actor("user");
const team = resource("tuple_delete/team", {
  roles: { member: user },
  can: ({ member }) => ({ view: member }),
});
const document = resource("tuple_delete/document", {
  roles: {
    viewer: [user, user.anyone, team.roles.member],
    editor: [user, team.roles.member],
  },
  can: ({ viewer, editor }) => ({ view: viewer, edit: editor }),
});
const model = compileAccess([user, team, document]);

const NAMESPACE = "tuple_delete";
const OTHER_NAMESPACE = "tuple_delete_other";
const viewer = document.roles.viewer.roleName;
const editor = document.roles.editor.roleName;
const member = team.roles.member.roleName;

/** The 0.6.6 delete predicate, kept verbatim as the behavioral oracle. */
const LEGACY_DELETE_WHERE = `namespace = $1 AND resource_kind = $2 AND ($3::text IS NULL OR resource_id = $3) AND ($4::text IS NULL OR relation = $4)
  AND ($5::text IS NULL OR subject_kind = $5) AND ($6::text IS NULL OR (CASE WHEN subject_is_wildcard THEN '*' ELSE subject_id END) = $6) AND ($7::text IS NULL OR subject_relation = $7)`;

function legacyValues(namespace: string, filter: RelationshipFilter): (string | null)[] {
  return [
    namespace,
    filter.resourceType,
    filter.resourceId || null,
    filter.relation || null,
    filter.subject?.type ?? null,
    filter.subject?.id || null,
    filter.subject?.relation || null,
  ];
}

function seedWrites(): RelationshipWrite[] {
  const subjects: { relation: string; subject: SubjectRef }[] = [];
  for (const relation of [viewer, editor]) {
    for (const id of ["alice", "bob"]) subjects.push({ relation, subject: { type: user.wireName, id } });
    for (const id of ["t1", "t2"]) {
      subjects.push({ relation, subject: { type: team.wireName, id, relation: member } });
    }
  }
  subjects.push({ relation: viewer, subject: { type: user.wireName, id: "*" } });
  const writes: RelationshipWrite[] = [];
  for (const id of ["doc-1", "doc-2", "doc-3"]) {
    for (const entry of subjects) {
      writes.push({ resource: { type: document.wireName, id }, relation: entry.relation, subject: entry.subject });
    }
  }
  for (const id of ["t1", "t2"]) {
    writes.push({
      resource: { type: team.wireName, id },
      relation: member,
      subject: { type: user.wireName, id: "alice" },
    });
  }
  return writes;
}

const resourceIds: (string | undefined)[] = [undefined, "", "doc-1", "missing"];
const relations: (string | undefined)[] = [undefined, "", viewer, editor];
const subjects: (SubjectRef | undefined)[] = [
  undefined,
  { type: user.wireName, id: "" },
  { type: user.wireName, id: "alice" },
  { type: user.wireName, id: "*" },
  { type: user.wireName, id: "*", relation: member },
  { type: user.wireName, id: "alice", relation: member },
  { type: team.wireName, id: "t1" },
  { type: team.wireName, id: "t1", relation: member },
  { type: team.wireName, id: "", relation: member },
  { type: team.wireName, id: "t1", relation: "" },
  { type: team.wireName, id: "*" },
];

function filterCases(): RelationshipFilter[] {
  const cases: RelationshipFilter[] = [];
  for (const resourceId of resourceIds) {
    for (const relation of relations) {
      for (const subject of subjects) {
        cases.push({
          resourceType: document.wireName,
          ...(resourceId === undefined ? {} : { resourceId }),
          ...(relation === undefined ? {} : { relation }),
          ...(subject === undefined ? {} : { subject }),
        });
      }
    }
  }
  return cases;
}

const rowKey =
  "namespace || '|' || resource_kind || '|' || resource_id || '|' || relation || '|' || subject_kind || '|' || subject_id || '|' || subject_relation || '|' || subject_is_wildcard::text";

async function allRowKeys(client: PoolClient): Promise<string[]> {
  const result = await client.query<{ key: string }>(
    `SELECT ${rowKey} AS key FROM dad_authorization_relationship ORDER BY key`,
  );
  return result.rows.map((row) => row.key);
}

function recordingAuthorization(client: PoolClient, recorded: PostgresQuery[]): PostgresAuthorization {
  const prepared = preparePostgresChecks(client);
  return new PostgresAuthorization({
    model,
    namespace: NAMESPACE,
    executor: {
      query(query) {
        recorded.push(query);
        return prepared.query(query);
      },
    },
  });
}

describe("PostgresTuples.delete", () => {
  let postgres: TestPostgres;
  let client: PoolClient;

  beforeAll(async () => {
    postgres = await startUnmigratedTestPostgres({ attributed: false });
    client = await postgres.pool.connect();
    await client.query(relationshipSchemaMigration.sql);
    for (const namespace of [NAMESPACE, OTHER_NAMESPACE]) {
      const authorization = new PostgresAuthorization({ model, namespace, executor: preparePostgresChecks(client) });
      await authorization.writeRelationships(seedWrites());
    }
  });

  afterAll(async () => {
    client.release();
    await postgres.stop();
  });

  it("deletes exactly the rows the 0.6.6 predicate selected for every present/absent filter combination", async () => {
    const cases = filterCases();
    let deletedTotal = 0;
    for (const filter of cases) {
      await client.query("BEGIN");
      try {
        const legacy = await client.query<{ key: string }>(
          `SELECT ${rowKey} AS key FROM dad_authorization_relationship WHERE ${LEGACY_DELETE_WHERE} ORDER BY key`,
          legacyValues(NAMESPACE, filter),
        );
        const before = await allRowKeys(client);
        const recorded: PostgresQuery[] = [];
        await recordingAuthorization(client, recorded).deleteRelationships(filter);
        const after = new Set(await allRowKeys(client));
        const deleted = before.filter((key) => !after.has(key));
        expect(deleted, JSON.stringify(filter)).toEqual(legacy.rows.map((row) => row.key));
        expect(recorded.map((query) => query.text).join("\n")).not.toMatch(/IS NULL OR|CASE WHEN/u);
        deletedTotal += deleted.length;
      } finally {
        await client.query("ROLLBACK");
      }
    }
    expect(cases.length).toBe(resourceIds.length * relations.length * subjects.length);
    expect(deletedTotal).toBeGreaterThan(0);
  });

  it("answers exact tuple-backed exists and list lookups, excluding expired rows", async () => {
    await client.query("BEGIN");
    try {
      const authorization = recordingAuthorization(client, []);
      await authorization.writeRelationships([
        {
          resource: { type: document.wireName, id: "doc-expired" },
          relation: editor,
          subject: { type: user.wireName, id: "carol" },
          expiresAt: new Date(Date.now() - 60_000),
        },
      ]);
      const exact = { resourceType: document.wireName, relation: viewer };
      await expect(authorization.relationshipExists({ ...exact, resourceId: "doc-1" })).resolves.toBe(true);
      await expect(authorization.relationshipExists({ ...exact, resourceId: "missing" })).resolves.toBe(false);
      await expect(
        authorization.relationshipExists({
          resourceType: document.wireName,
          resourceId: "doc-expired",
          relation: editor,
        }),
      ).resolves.toBe(false);
      await expect(
        authorization.listDirectSubjects({ resource: { type: document.wireName, id: "doc-1" }, relation: viewer }),
      ).resolves.toEqual([
        { type: team.wireName, id: "t1", relation: member },
        { type: team.wireName, id: "t2", relation: member },
        { type: user.wireName, id: "*" },
        { type: user.wireName, id: "alice" },
        { type: user.wireName, id: "bob" },
      ]);
      await expect(
        authorization.listDirectSubjects({
          resource: { type: document.wireName, id: "doc-expired" },
          relation: editor,
        }),
      ).resolves.toEqual([]);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("still refuses an empty resource type", async () => {
    await expect(recordingAuthorization(client, []).deleteRelationships({ resourceType: "" })).rejects.toThrow(
      "requires a resource type",
    );
  });

  it("plans a subject-scoped delete without resourceId through the subject lookup index", async () => {
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO dad_authorization_relationship (namespace, resource_kind, resource_id, relation, subject_kind, subject_id)
         SELECT $1, $2, 'bulk-' || n, $3, $4, 'user-' || (n % 5000)
         FROM generate_series(1, 50000) AS n`,
        [NAMESPACE, document.wireName, viewer, user.wireName],
      );
      await client.query("ANALYZE dad_authorization_relationship");
      const recorded: PostgresQuery[] = [];
      await recordingAuthorization(client, recorded).deleteRelationships({
        resourceType: document.wireName,
        subject: { type: user.wireName, id: "user-42" },
      });
      const deleteQuery = recorded.find((query) => query.text.startsWith("DELETE"));
      if (deleteQuery === undefined) throw new Error("Expected a DELETE query");
      const plan = await client.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (FORMAT JSON) ${deleteQuery.text}`,
        deleteQuery.values,
      );
      const planText = JSON.stringify(plan.rows[0]?.["QUERY PLAN"]);
      expect(planText).toContain("dad_authorization_relationship_subject_lookup");
      expect(planText).not.toContain("Seq Scan");
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
