import { compileAccessFromIr, parseZed } from "@dads-framework/access";
import { startUnmigratedTestPostgres } from "@dads-framework/postgres/testing";
import { expect, it } from "vitest";
import { PostgresAuthorization, preparePostgresChecks, relationshipSchemaMigration } from "./index.js";
import { DEFAULT_PREPARED_CHECK_LIMITS } from "./prepared-statement-limits.js";

const roles = Array.from({ length: 31 }, (_, i) => `role_${String(i)}`);
const model = compileAccessFromIr(
  parseZed(`
  definition user {}
  definition team {
    relation member: user | team#member
  }
  definition company {
    relation manager: user
    permission manage = manager
  }
  definition site {
    relation owner: company
    relation blocked: user
    relation public_read: user:*
    relation member: user
    ${roles.map((name) => `relation ${name}: user | team#member`).join("\n")}
    permission enter = ${roles.join(" + ")} + owner->manage + public_read
    permission overview = (enter & member) - blocked
    ${roles.map((role, i) => `permission page_${String(i)} = ${role} + owner->manage`).join("\n")}
  }
`),
);

function ask(id: string, permission = "overview", user = "alice") {
  return { subject: { type: "user", id: user }, resource: { type: "site", id }, permission };
}

it("prepares a wide point check and mixed batch with ordered, subject-specific decisions", async () => {
  const db = await startUnmigratedTestPostgres({ attributed: false, maxConnections: 1 });
  try {
    await db.pool.query(relationshipSchemaMigration.sql);
    await db.pool.query(`
      INSERT INTO dad_authorization_relationship
      (namespace,resource_kind,resource_id,relation,subject_kind,subject_id,subject_relation,subject_is_wildcard,expires_at)
      VALUES
      ('ns','site','group','role_30','team','outer','member',false,NULL),
      ('ns','team','outer','member','team','inner','member',false,NULL),
      ('ns','team','inner','member','team','outer','member',false,NULL),
      ('ns','team','inner','member','user','alice','',false,NULL),
      ('ns','site','parent','owner','company','one','',false,NULL),
      ('ns','company','one','manager','user','alice','',false,NULL),
      ('ns','site','blocked','blocked','user','alice','',false,NULL),
      ('ns','site','blocked','role_2','user','alice','',false,NULL),
      ('ns','site','expired','role_3','user','alice','',false,now()),
      ('ns','site','wild','public_read','user','','',true,NULL),
      ('ns','site','invalid','role_3','team','inner','wrong',false,NULL),
      ('other','site','foreign','role_4','user','alice','',false,NULL);
      INSERT INTO dad_authorization_relationship(namespace,resource_kind,resource_id,relation,subject_kind,subject_id)
      SELECT 'ns','site',id,'member','user','alice'
      FROM unnest(ARRAY['group','parent','blocked','expired','wild','invalid','foreign']) id
    `);
    const auth = new PostgresAuthorization({ namespace: "ns", model, executor: preparePostgresChecks(db.pool) });
    const cases = [
      ask("group"),
      ask("missing"),
      ask("parent"),
      ask("blocked"),
      ask("expired"),
      ask("wild"),
      ask("invalid"),
      ask("foreign"),
      ask("group", "overview", "bob"),
      ask("unknown", "unknown"),
      ask("group"),
    ];
    const expected = [true, false, true, false, false, true, false, false, false, false, true];
    for (const [index, query] of cases.entries()) expect(await auth.check(query)).toBe(expected[index]);
    const pages = Array.from({ length: 540 }, (_, i) =>
      ask(i % 20 === 0 ? "parent" : "missing", `page_${String(Math.floor(i / 20))}`),
    );
    const batch = [...cases, ...pages];
    const answers = [...expected, ...pages.map((q) => q.resource.id === "parent")];
    expect(await auth.checkMany(batch)).toEqual(answers);
    expect(await auth.checkMany(cases)).toEqual(expected);
    const prepared = await db.pool.query<{ statement: string }>(
      "SELECT statement FROM pg_prepared_statements WHERE name LIKE 'dad_check_%'",
    );
    expect(prepared.rows).toHaveLength(3);
    for (const { statement } of prepared.rows) {
      expect(Buffer.byteLength(statement)).toBeLessThanOrEqual(DEFAULT_PREPARED_CHECK_LIMITS.maxStatementBytes);
      expect(statement.match(/dad_authorization_relationship/g)?.length).toBeLessThan(10);
    }
  } finally {
    await db.stop();
  }
}, 60_000);
