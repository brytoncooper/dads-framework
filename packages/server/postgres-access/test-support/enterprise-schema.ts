import {
  type AccessIrDefinition,
  type AccessIrRole,
  type AccessIrSubject,
  type AccessIrTerm,
  type AccessModel,
  compileAccessFromIr,
} from "@dads-framework/access";

/**
 * A schema shaped like the audited 451-permission production schema: relation
 * names reused across many entity kinds (`owner`, `facility`, `member`),
 * `permission_set#member` usersets, wildcard relations used inside `&` and `-`,
 * multi-hop arrows, `parent_platform->administer` super-admin paths, expiring
 * grants, and one polymorphic arrow whose targets give the same relation name
 * different capabilities. `seed` varies the compound permissions only, so the
 * structural guarantees the tests rely on hold for every seed.
 */
export const ENTERPRISE = {
  user: "user",
  companyActor: "ent/company_actor",
  supportActor: "ent/support_actor",
  edgeDevice: "ent/edge_device",
  platform: "ent/platform",
  permissionSet: "ent/permission_set",
  organization: "ent/organization",
  facility: "ent/facility",
  order: "ent/order",
  execution: "ent/execution",
  product: "ent/product",
  recipe: "ent/recipe",
  asset: "ent/asset",
  meter: "ent/meter",
  relationship: "ent/relationship",
} as const;

/** Every permission name each fuzzed resource kind exposes, in a stable order. */
export const ENTERPRISE_PERMISSIONS = {
  [ENTERPRISE.order]: [
    "view",
    "manage",
    "view_truck",
    "view_open",
    "view_as_named_party",
    "sync_read",
    "site_view",
    "audit",
    "compound",
  ],
  [ENTERPRISE.execution]: ["view", "manage", "discover", "compound"],
  [ENTERPRISE.facility]: ["view", "administer", "placed_here", "audit", "compound"],
  [ENTERPRISE.product]: ["view"],
  [ENTERPRISE.recipe]: ["view"],
} as const;

/** Actor subject kinds, one per production actor family. */
export const ENTERPRISE_SUBJECT_KINDS = [
  ENTERPRISE.user,
  ENTERPRISE.companyActor,
  ENTERPRISE.supportActor,
  ENTERPRISE.edgeDevice,
] as const;

const E = ENTERPRISE;
const type = (wireName: string, expiration = false): AccessIrSubject =>
  expiration ? { kind: "type", wireName, expiration: true } : { kind: "type", wireName };
const anyone = (wireName: string): AccessIrSubject => ({ kind: "wildcard", wireName, expiration: true });
const permissionSetMember: AccessIrSubject = { kind: "userset", wireName: E.permissionSet, relation: "member" };
const role = (name: string, subjects: readonly AccessIrSubject[]): AccessIrRole => ({ name, subjects });
const rel = (name: string): AccessIrTerm => ({ kind: "role", name });
const perm = (name: string): AccessIrTerm => ({ kind: "permission", name });
const arrow = (roleName: string, targetPermission: string): AccessIrTerm => ({
  kind: "through",
  roleName,
  targetPermission,
});
const or = (...terms: readonly AccessIrTerm[]): AccessIrTerm => ({ kind: "or", terms });
const and = (left: AccessIrTerm, right: AccessIrTerm): AccessIrTerm => ({ kind: "both", left, right });
const minus = (term: AccessIrTerm, banned: AccessIrTerm): AccessIrTerm => ({ kind: "excluding", term, banned });

const people = [type(E.user, true), type(E.companyActor)];
const grantees = [...people, permissionSetMember];
const tenancy = [anyone(E.user), anyone(E.companyActor), anyone(E.supportActor)];
const modes = [...tenancy, anyone(E.edgeDevice)];

/** Deterministic linear-congruential generator; `bound` must be positive. */
export function seededPick(seed: number): (bound: number) => number {
  let state = seed >>> 0;
  return (bound) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % bound;
  };
}

function randomTerm(pick: (bound: number) => number, atoms: readonly AccessIrTerm[], depth: number): AccessIrTerm {
  const fallback = atoms[0] ?? rel("blocked");
  if (depth <= 0 || pick(3) === 0) return atoms[pick(atoms.length)] ?? fallback;
  const left = randomTerm(pick, atoms, depth - 1);
  const right = randomTerm(pick, atoms, depth - 1);
  const operator = pick(3);
  if (operator === 0) return or(left, right);
  if (operator === 1) return and(left, right);
  return minus(left, right);
}

function platformDefinitions(): AccessIrDefinition[] {
  return [
    ...ENTERPRISE_SUBJECT_KINDS.map((wireName) => ({ wireName, roles: [], permissions: [] })),
    {
      wireName: E.platform,
      roles: [role("super_admin", [type(E.user)])],
      permissions: [{ name: "administer", terms: [rel("super_admin")] }],
    },
    {
      wireName: E.permissionSet,
      roles: [
        role("member", [type(E.user, true), type(E.companyActor), permissionSetMember]),
        role("facility", [type(E.facility)]),
      ],
      permissions: [{ name: "granted", terms: [rel("member")] }],
    },
  ];
}

function organizationDefinition(): AccessIrDefinition {
  return {
    wireName: E.organization,
    roles: [
      role("parent_platform", [type(E.platform)]),
      role("admin", grantees),
      role("member", [type(E.user, true), type(E.companyActor, true), permissionSetMember]),
      role("platform_tenancy", tenancy),
      role("support_read", [type(E.supportActor)]),
      role("banned", people),
    ],
    permissions: [
      { name: "administer", terms: [or(rel("admin"), arrow("parent_platform", "administer"))] },
      {
        name: "view_orders",
        terms: [minus(or(rel("member"), perm("administer"), rel("support_read")), rel("banned"))],
      },
      { name: "tenant", terms: [rel("platform_tenancy")] },
      { name: "member_view", terms: [rel("member")] },
      { name: "audit", terms: [or(perm("administer"), rel("member"), rel("support_read"))] },
    ],
  };
}

function facilityDefinition(pick: (bound: number) => number): AccessIrDefinition {
  const atoms = [
    rel("member"),
    rel("admin"),
    rel("all_facilities_worker"),
    arrow("owner", "tenant"),
    arrow("owner", "administer"),
  ];
  return {
    wireName: E.facility,
    roles: [
      role("owner", [type(E.organization)]),
      role("parent_platform", [type(E.platform)]),
      // Same relation name as organization#member, but no userset target.
      role("member", people),
      role("admin", grantees),
      role("all_facilities_worker", people),
      role("sync_read", [type(E.edgeDevice)]),
    ],
    permissions: [
      {
        name: "administer",
        terms: [or(rel("admin"), arrow("owner", "administer"), arrow("parent_platform", "administer"))],
      },
      { name: "view", terms: [or(rel("member"), rel("all_facilities_worker"), perm("administer"))] },
      { name: "placed_here", terms: [arrow("owner", "tenant")] },
      { name: "sync", terms: [rel("sync_read")] },
      { name: "member_view", terms: [rel("member")] },
      { name: "audit", terms: [or(arrow("owner", "audit"), perm("view"), arrow("parent_platform", "administer"))] },
      { name: "compound", terms: [randomTerm(pick, atoms, 2)] },
    ],
  };
}

function orderDefinition(pick: (bound: number) => number): AccessIrDefinition {
  const atoms = [
    rel("order_viewer"),
    rel("mode_truck"),
    rel("blocked"),
    arrow("owner", "administer"),
    arrow("party", "view_orders"),
    arrow("authorized_facility", "view"),
    arrow("authorized_facility", "placed_here"),
    arrow("site", "member_view"),
  ];
  return {
    wireName: E.order,
    roles: [
      role("owner", [type(E.organization)]),
      role("party", [type(E.organization)]),
      role("authorized_facility", [type(E.facility)]),
      role("ticketed_facility", [type(E.facility)]),
      // Polymorphic: facility#member has no usersets, organization#member does.
      role("site", [type(E.facility), type(E.organization)]),
      role("order_viewer", grantees),
      role("order_manager", people),
      role("parent_platform", [type(E.platform)]),
      role("mode_truck", modes),
      role("blocked", people),
    ],
    permissions: [
      {
        name: "manage",
        terms: [or(rel("order_manager"), arrow("owner", "administer"), arrow("parent_platform", "administer"))],
      },
      {
        name: "view_as_named_party",
        terms: [minus(arrow("party", "view_orders"), arrow("authorized_facility", "placed_here"))],
      },
      {
        name: "view",
        terms: [
          or(
            rel("order_viewer"),
            perm("manage"),
            perm("view_as_named_party"),
            arrow("authorized_facility", "view"),
            arrow("ticketed_facility", "view"),
          ),
        ],
      },
      { name: "view_truck", terms: [and(perm("view"), rel("mode_truck"))] },
      { name: "view_open", terms: [minus(perm("view"), rel("blocked"))] },
      { name: "sync_read", terms: [or(arrow("authorized_facility", "sync"), arrow("ticketed_facility", "sync"))] },
      { name: "site_view", terms: [arrow("site", "member_view")] },
      {
        name: "audit",
        terms: [
          or(
            arrow("owner", "audit"),
            arrow("authorized_facility", "audit"),
            arrow("ticketed_facility", "audit"),
            arrow("party", "audit"),
            perm("view"),
          ),
        ],
      },
      { name: "compound", terms: [randomTerm(pick, atoms, 3)] },
    ],
  };
}

function executionDefinition(pick: (bound: number) => number): AccessIrDefinition {
  const atoms = [
    rel("mode_truck"),
    rel("mode_rail"),
    rel("blocked"),
    arrow("order", "view"),
    arrow("order", "manage"),
    arrow("facility", "view"),
    arrow("owner", "view_orders"),
  ];
  return {
    wireName: E.execution,
    roles: [
      role("order", [type(E.order)]),
      role("facility", [type(E.facility)]),
      role("owner", [type(E.organization)]),
      role("mode_truck", modes),
      role("mode_rail", modes),
      role("blocked", people),
    ],
    permissions: [
      {
        name: "view",
        terms: [
          minus(
            or(and(arrow("order", "view"), rel("mode_truck")), and(arrow("facility", "view"), rel("mode_rail"))),
            rel("blocked"),
          ),
        ],
      },
      { name: "manage", terms: [or(arrow("order", "manage"), arrow("facility", "administer"))] },
      {
        name: "discover",
        terms: [
          or(
            perm("view"),
            perm("manage"),
            arrow("order", "audit"),
            arrow("facility", "audit"),
            arrow("owner", "audit"),
            arrow("order", "view_as_named_party"),
          ),
        ],
      },
      { name: "compound", terms: [randomTerm(pick, atoms, 3)] },
    ],
  };
}

/** Entity kinds that only exist to reuse `owner` / `facility` relation names. */
function siblingDefinitions(): AccessIrDefinition[] {
  const ownedAndSited = (wireName: string): AccessIrDefinition => ({
    wireName,
    roles: [role("owner", [type(E.organization)]), role("facility", [type(E.facility)]), role("member", people)],
    permissions: [
      { name: "view", terms: [or(rel("member"), arrow("owner", "view_orders"), arrow("facility", "view"))] },
    ],
  });
  const sited = (wireName: string): AccessIrDefinition => ({
    wireName,
    roles: [role("facility", [type(E.facility)])],
    permissions: [{ name: "view", terms: [arrow("facility", "view")] }],
  });
  return [
    ownedAndSited(E.product),
    ownedAndSited(E.recipe),
    sited(E.asset),
    sited(E.meter),
    {
      wireName: E.relationship,
      roles: [role("owner", [type(E.organization)]), role("party", [type(E.organization)])],
      permissions: [{ name: "view", terms: [or(arrow("owner", "view_orders"), arrow("party", "view_orders"))] }],
    },
  ];
}

/** Builds the production-shaped schema; `seed` varies only the `compound` permissions. */
export function buildEnterpriseSchema(seed: number): AccessModel {
  const pick = seededPick(seed * 7_919 + 10_017);
  return compileAccessFromIr([
    ...platformDefinitions(),
    organizationDefinition(),
    facilityDefinition(pick),
    orderDefinition(pick),
    executionDefinition(pick),
    ...siblingDefinitions(),
  ]);
}
