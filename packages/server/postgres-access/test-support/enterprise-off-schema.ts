import type { Pool } from "pg";

import { ENTERPRISE } from "./enterprise-schema.js";

const E = ENTERPRISE;
type RawRow = readonly [
  kind: string,
  id: string,
  relation: string,
  subjectKind: string,
  subjectId: string,
  subjectRelation: string,
];

/**
 * Userset rows written by raw SQL, bypassing write validation. Each one is
 * off-schema, so under the access contract none of them may grant anything:
 * a userset on a relation that declares no usersets, a userset naming a
 * subject pair the relation does not declare, and an undeclared link in the
 * middle of an otherwise valid nested chain. The valid rows around them make
 * every off-schema row the only missing step to a grant.
 */
const OFF_SCHEMA_USERSETS: readonly RawRow[] = [
  // facility#member declares no usersets.
  [E.facility, "n0", "member", E.permissionSet, "n0", "member"],
  // organization#admin declares permission_set#member, not organization#member.
  [E.organization, "n1", "admin", E.organization, "n0", "member"],
  // order#order_viewer declares permission_set#member, not facility#member.
  [E.order, "n0", "order_viewer", E.facility, "n1", "member"],
  // Mid-chain: permission_set#member does not declare facility#member ...
  [E.permissionSet, "n1", "member", E.facility, "n2", "member"],
  // ... while these valid rows complete the chain around it.
  [E.facility, "n2", "member", E.user, "a1", ""],
  [E.organization, "n0", "admin", E.permissionSet, "n1", "member"],
  [E.organization, "n0", "member", E.companyActor, "a1", ""],
];

/** Inserts the off-schema userset rows into `namespace` without validation. */
export async function insertOffSchemaUsersets(pool: Pool, namespace: string): Promise<void> {
  for (const [kind, id, relation, subjectKind, subjectId, subjectRelation] of OFF_SCHEMA_USERSETS) {
    await pool.query(
      `INSERT INTO dad_authorization_relationship
         (namespace, resource_kind, resource_id, relation, subject_kind, subject_id, subject_relation, subject_is_wildcard)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false)
       ON CONFLICT DO NOTHING`,
      [namespace, kind, id, relation, subjectKind, subjectId, subjectRelation],
    );
  }
}
