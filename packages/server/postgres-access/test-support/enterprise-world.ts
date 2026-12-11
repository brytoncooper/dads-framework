import type { RelationshipWrite } from "@dads-framework/spicedb-access";

import { ENTERPRISE, ENTERPRISE_SUBJECT_KINDS, seededPick } from "./enterprise-schema.js";

type Ref = { readonly type: string; readonly id: string };
type Subject = Ref & { readonly relation?: string };

/** App-table rows whose FK columns mirror the single scoped parent tuples. */
export type EnterpriseOrderRow = { readonly id: string; readonly ownerId: string; readonly facilityId: string };
export type EnterpriseExecutionRow = {
  readonly id: string;
  readonly orderId: string;
  readonly facilityId: string;
  readonly ownerId: string;
};

export type EnterpriseWorld = {
  readonly writes: readonly RelationshipWrite[];
  readonly actors: readonly Ref[];
  /** Every resource id of each fuzzed kind; also the lookup universe. */
  readonly ids: Readonly<Record<string, readonly string[]>>;
  readonly orderRows: readonly EnterpriseOrderRow[];
  readonly executionRows: readonly EnterpriseExecutionRow[];
};

const E = ENTERPRISE;
// Ids are deliberately reused across every resource kind and every subject
// kind, so a plan that confuses kinds produces a wrong answer, not a slow one.
const ORGS = ["n0", "n1"];
const SETS = ["n0", "n1"];
const FACILITIES = ["n0", "n1", "n2"];
const ORDERS = ["n0", "n1", "n2", "n3"];
const EXECUTIONS = ["n0", "n1", "n2"];
const PRODUCTS = ["n0", "n1"];
const RECIPES = ["n0"];
const ACTORS: readonly Ref[] = [
  { type: E.user, id: "a0" },
  { type: E.user, id: "a1" },
  { type: E.user, id: "a2" },
  { type: E.companyActor, id: "a0" },
  { type: E.companyActor, id: "a1" },
  { type: E.supportActor, id: "a0" },
  { type: E.edgeDevice, id: "a0" },
];
const PEOPLE = ACTORS.filter((actor) => actor.type === E.user || actor.type === E.companyActor);

/** Builds one small seeded tenant world sized for the Lean oracle. */
export function buildEnterpriseWorld(seed: number, nowMs: number): EnterpriseWorld {
  const pick = seededPick(seed * 31_337 + 9);
  const writes: RelationshipWrite[] = [];
  const one = <Item>(items: readonly Item[], fallback: Item): Item => items[pick(items.length)] ?? fallback;
  const chance = (oneIn: number): boolean => pick(oneIn) === 0;
  const expiry = (): { readonly expiresAt?: Date } => {
    const roll = pick(6);
    if (roll === 0) return { expiresAt: new Date(nowMs - 60_000) };
    if (roll === 1) return { expiresAt: new Date(nowMs + 3_600_000) };
    return {};
  };
  const person = (): Ref => one(PEOPLE, { type: E.user, id: "a0" });
  const grantee = (): Subject =>
    chance(3) ? { type: E.permissionSet, id: one(SETS, "n0"), relation: "member" } : person();
  const write = (resource: Ref, relation: string, subject: Subject, extra: { readonly expiresAt?: Date } = {}) => {
    writes.push({ resource, relation, subject, ...extra });
  };
  const wildcard = (resource: Ref, relation: string, kinds: readonly string[]) => {
    write(resource, relation, { type: one(kinds, E.user), id: "*" }, chance(4) ? expiry() : {});
  };

  if (chance(2)) write({ type: E.platform, id: "n0" }, "super_admin", { type: E.user, id: "a2" });
  for (const id of SETS) {
    const set = { type: E.permissionSet, id };
    write(set, "member", person(), expiry());
    if (chance(2)) write(set, "member", { type: E.permissionSet, id: one(SETS, "n0"), relation: "member" });
  }
  for (const id of ORGS) {
    const org = { type: E.organization, id };
    write(org, "parent_platform", { type: E.platform, id: "n0" });
    if (chance(2)) wildcard(org, "platform_tenancy", [E.user, E.companyActor, E.supportActor]);
    if (chance(2)) write(org, "admin", grantee(), expiry());
    if (chance(2)) write(org, "member", grantee(), expiry());
    if (chance(3)) write(org, "support_read", { type: E.supportActor, id: "a0" });
    if (chance(4)) write(org, "banned", person());
  }
  const facilityOwner = new Map<string, string>();
  for (const id of FACILITIES) {
    const facility = { type: E.facility, id };
    const owner = one(ORGS, "n0");
    facilityOwner.set(id, owner);
    write(facility, "owner", { type: E.organization, id: owner });
    if (chance(3)) write(facility, "parent_platform", { type: E.platform, id: "n0" });
    if (chance(2)) write(facility, "member", person(), expiry());
    if (chance(3)) write(facility, "admin", grantee());
    if (chance(3)) write(facility, "all_facilities_worker", person());
    if (chance(2)) write(facility, "sync_read", { type: E.edgeDevice, id: "a0" });
  }
  const orderRows = ORDERS.map((id) => writeOrder(id));
  function writeOrder(id: string): EnterpriseOrderRow {
    const order = { type: E.order, id };
    const facilityId = one(FACILITIES, "n0");
    const ownerId = facilityOwner.get(facilityId) ?? "n0";
    write(order, "owner", { type: E.organization, id: ownerId });
    write(order, "authorized_facility", { type: E.facility, id: facilityId });
    if (chance(2)) write(order, "party", { type: E.organization, id: one(ORGS, "n0") });
    if (chance(2)) write(order, "ticketed_facility", { type: E.facility, id: one(FACILITIES, "n0") });
    if (chance(2))
      write(order, "site", chance(2) ? { type: E.facility, id: facilityId } : { type: E.organization, id: ownerId });
    if (chance(2)) write(order, "order_viewer", grantee(), expiry());
    if (chance(3)) write(order, "order_manager", person());
    if (chance(3)) write(order, "parent_platform", { type: E.platform, id: "n0" });
    if (!chance(3)) wildcard(order, "mode_truck", ENTERPRISE_SUBJECT_KINDS);
    if (chance(4)) write(order, "blocked", person());
    return { id, ownerId, facilityId };
  }
  const executionRows = EXECUTIONS.map((id) => writeExecution(id));
  function writeExecution(id: string): EnterpriseExecutionRow {
    const execution = { type: E.execution, id };
    const parent = orderRows[pick(orderRows.length)] ?? { id: "n0", ownerId: "n0", facilityId: "n0" };
    write(execution, "order", { type: E.order, id: parent.id });
    write(execution, "facility", { type: E.facility, id: parent.facilityId });
    write(execution, "owner", { type: E.organization, id: parent.ownerId });
    if (!chance(3)) wildcard(execution, "mode_truck", ENTERPRISE_SUBJECT_KINDS);
    if (chance(2)) wildcard(execution, "mode_rail", ENTERPRISE_SUBJECT_KINDS);
    if (chance(4)) write(execution, "blocked", person());
    return { id, orderId: parent.id, facilityId: parent.facilityId, ownerId: parent.ownerId };
  }
  for (const [kind, ids] of [
    [E.product, PRODUCTS],
    [E.recipe, RECIPES],
  ] as const) {
    for (const id of ids) {
      write({ type: kind, id }, "owner", { type: E.organization, id: one(ORGS, "n0") });
      write({ type: kind, id }, "facility", { type: E.facility, id: one(FACILITIES, "n0") });
      if (chance(3)) write({ type: kind, id }, "member", person());
    }
  }
  // Same relation names on kinds nobody queries: noise for kind-blind hops.
  write({ type: E.asset, id: "n0" }, "facility", { type: E.facility, id: one(FACILITIES, "n0") });
  write({ type: E.meter, id: "n1" }, "facility", { type: E.facility, id: one(FACILITIES, "n0") });
  write({ type: E.relationship, id: "n0" }, "owner", { type: E.organization, id: one(ORGS, "n0") });
  return {
    writes,
    actors: ACTORS,
    ids: {
      [E.order]: ORDERS,
      [E.execution]: EXECUTIONS,
      [E.facility]: FACILITIES,
      [E.product]: PRODUCTS,
      [E.recipe]: RECIPES,
    },
    orderRows,
    executionRows,
  };
}
