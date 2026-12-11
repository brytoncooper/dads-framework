import { actor, anyOf, compileAccess, resource } from "@dads-framework/access";

// Two parent arrows per layer double the inline SQL per level, so the deepest
// layers cross the shared-plan threshold while shallow ones stay inline.
const user = actor("user");
const team = resource("layered/team", { roles: { member: user } });
const l0 = resource("layered/l0", {
  roles: { r0: user, r1: user, r2: team.roles.member, r3: user.anyone },
  can: ({ r0, r1, r2, r3 }) => ({ view: anyOf(r0, r1, r2, r3), edit: anyOf(r0, r2) }),
});
const l1 = resource("layered/l1", {
  roles: { a: l0, b: l0, r0: user, r1: user, r2: team.roles.member },
  can: ({ a, b, r0, r1, r2 }) => ({
    view: anyOf(r0, r1, r2, a.view, b.view, a.edit, b.edit),
    edit: anyOf(r0, r2, a.edit, b.edit),
  }),
});
const l2 = resource("layered/l2", {
  roles: { a: l1, b: l1, r0: user, r1: user, r2: team.roles.member },
  can: ({ a, b, r0, r1, r2 }) => ({
    view: anyOf(r0, r1, r2, a.view, b.view, a.edit, b.edit),
    edit: anyOf(r0, r2, a.edit, b.edit),
  }),
});
const l3 = resource("layered/l3", {
  roles: { a: l2, b: l2, r0: user, r1: user, r2: team.roles.member },
  can: ({ a, b, r0, r1, r2 }) => ({
    view: anyOf(r0, r1, r2, a.view, b.view, a.edit, b.edit),
    edit: anyOf(r0, r2, a.edit, b.edit),
  }),
});
const l4 = resource("layered/l4", {
  roles: { a: l3, b: l3, r0: user, r1: user, r2: team.roles.member },
  can: ({ a, b, r0, r1, r2 }) => ({
    view: anyOf(r0, r1, r2, a.view, b.view, a.edit, b.edit),
    edit: anyOf(r0, r2, a.edit, b.edit),
  }),
});
const l5 = resource("layered/l5", {
  roles: { a: l4, b: l4, r0: user, r1: user, r2: team.roles.member },
  can: ({ a, b, r0, r1, r2 }) => ({
    view: anyOf(r0, r1, r2, a.view, b.view, a.edit, b.edit),
    edit: anyOf(r0, r2, a.edit, b.edit),
  }),
});
const l6 = resource("layered/l6", {
  roles: { a: l5, b: l5, r0: user, r1: user, r2: team.roles.member },
  can: ({ a, b, r0, r1, r2 }) => ({
    view: anyOf(r0, r1, r2, a.view, b.view, a.edit, b.edit),
    edit: anyOf(r0, r2, a.edit, b.edit),
  }),
});

/** Seven layers (`layered/l0` … `layered/l6`) plus a team userset and a wildcard root role. */
export const layeredModel = compileAccess([user, team, l0, l1, l2, l3, l4, l5, l6]);
