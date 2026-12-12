import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "../src/policy/policy-model.js";

const throughParent = (permission: string): CompiledPermissionExpression => ({
  kind: "through",
  relation: "parent",
  permission,
});

// `group#member` and `facility#viewer` accept usersets; `organization#admin`,
// `facility#admin`, and `facility#reader` do not.
export const subjectPruningModel: AuthorizationModelDefinition = {
  entities: [
    { sourceName: "user", wireName: "user" },
    { sourceName: "device", wireName: "device" },
    { sourceName: "group", wireName: "group" },
    { sourceName: "organization", wireName: "organization" },
    { sourceName: "facility", wireName: "facility" },
    { sourceName: "record", wireName: "record" },
  ],
  relations: [
    {
      authority: "system",
      entity: "group",
      sourceName: "member",
      wireName: "member",
      targets: [
        { kind: "entity", entity: "user" },
        { kind: "subject-set", entity: "group", relation: "member" },
      ],
    },
    {
      authority: "system",
      entity: "organization",
      sourceName: "admin",
      wireName: "admin",
      targets: [{ kind: "entity", entity: "user" }],
    },
    {
      authority: "system",
      entity: "facility",
      sourceName: "admin",
      wireName: "admin",
      targets: [{ kind: "entity", entity: "user" }],
    },
    {
      authority: "system",
      entity: "facility",
      sourceName: "reader",
      wireName: "reader",
      targets: [{ kind: "entity", entity: "device" }],
    },
    {
      authority: "system",
      entity: "facility",
      sourceName: "viewer",
      wireName: "viewer",
      targets: [
        { kind: "entity", entity: "user" },
        { kind: "wildcard", entity: "user" },
        { kind: "subject-set", entity: "group", relation: "member" },
      ],
    },
    {
      authority: "system",
      entity: "record",
      sourceName: "parent",
      wireName: "parent",
      targets: [
        { kind: "entity", entity: "organization" },
        { kind: "entity", entity: "facility" },
      ],
    },
    {
      authority: "system",
      entity: "record",
      sourceName: "owner_org",
      wireName: "owner_org",
      targets: [{ kind: "entity", entity: "organization" }],
    },
  ],
  permissions: [
    {
      entity: "organization",
      sourceName: "administer",
      wireName: "administer",
      expression: { kind: "relation", relation: "admin" },
    },
    {
      entity: "facility",
      sourceName: "administer",
      wireName: "administer",
      expression: { kind: "relation", relation: "admin" },
    },
    {
      entity: "facility",
      sourceName: "read",
      wireName: "read",
      expression: { kind: "relation", relation: "reader" },
    },
    {
      entity: "facility",
      sourceName: "view",
      wireName: "view",
      expression: { kind: "relation", relation: "viewer" },
    },
    {
      entity: "record",
      sourceName: "administer",
      wireName: "administer",
      expression: throughParent("administer"),
    },
    {
      entity: "record",
      sourceName: "ownerAdminister",
      wireName: "owner_administer",
      expression: { kind: "through", relation: "owner_org", permission: "administer" },
    },
    {
      // Large enough that checkMany evaluates it through the shared plan.
      entity: "record",
      sourceName: "wide",
      wireName: "wide",
      expression: {
        kind: "any-of",
        expressions: Array.from({ length: 30 }, (_, index) =>
          throughParent(["administer", "read", "view"][index % 3] ?? "administer"),
        ),
      },
    },
  ],
  lifecycle: [],
};
