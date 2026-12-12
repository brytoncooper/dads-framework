import { describe, expect, it } from "vitest";
import { subjectPruningModel as model } from "../../test-support/subject-pruning-model.js";
import { compilePostgresCheck, compilePostgresCheckMany } from "./compile-postgres-policy.js";

describe("forward relation checks behind arrows", () => {
  it("uses a direct lookup for non-userset leaves behind polymorphic arrows", () => {
    const plan = compilePostgresCheck(model, "tenant-a", {
      subject: { type: "user", id: "user-1" },
      resource: { type: "record", id: "record-1" },
      permission: "administer",
    });

    expect(plan.text).toContain("through_tuple_0.subject_kind = $");
    expect(plan.text).not.toContain("WITH RECURSIVE");
  });

  it("guards single-target arrows by the declared kind and drops spurious recursion", () => {
    // Arrows follow only declared target kinds, as in the Lean semantics.
    const plan = compilePostgresCheck(model, "tenant-a", {
      subject: { type: "user", id: "user-1" },
      resource: { type: "record", id: "record-1" },
      permission: "owner_administer",
    });

    expect(plan.text).toMatch(/through_tuple_0\.subject_kind = \$\d+ AND/);
    expect(plan.values).toContain("organization");
    expect(plan.text).not.toContain("WITH RECURSIVE");
  });
});

describe("checkMany shared branches", () => {
  const item = (subjectType: string, id: string) => ({
    subject: { type: subjectType, id },
    resource: { type: "record", id: "record-1" },
    permission: "wide",
  });

  it("prunes relations the batch's only subject type cannot reach", () => {
    const users = compilePostgresCheckMany(model, "tenant-a", [item("user", "u1"), item("user", "u2")]);
    const devices = compilePostgresCheckMany(model, "tenant-a", [item("device", "d1")]);

    expect(users.text).toContain("linear_hits_0");
    expect(users.values).not.toContain("reader");
    expect(users.values).toContain("admin");
    expect(devices.values).toContain("reader");
    expect(devices.values).not.toContain("admin");
  });

  it("shares one plan across the subject types of a mixed batch, deciding each row by its own subject kind", () => {
    const mixed = compilePostgresCheckMany(model, "tenant-a", [item("user", "u1"), item("device", "d1")]);

    expect(mixed.text).toContain("linear_hits_0");
    expect(mixed.values).toContain("reader");
    expect(mixed.values).toContain("admin");
    // One seed for the identity, not one plan per subject type.
    expect(mixed.text.match(/FROM input WHERE/g)).toHaveLength(1);
    expect(mixed.text).toContain("tuple.subject_kind = candidate.subject_kind");
  });
});
