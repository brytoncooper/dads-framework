/**
 * What: a fault is described with the errors that caused it, bounded, and with
 * the Postgres facts that name the schema rather than a row.
 * Why: a wrapped driver error says "query failed" and keeps the reason one
 * level down. Following it must not loop, must not lose the fault it explains,
 * must not regroup it, and must not carry a customer's value out with it.
 */

import { describe, expect, it } from "vitest";

import { describeException } from "./describe-exception.js";

function chainOf(length: number): Error {
  let error = new Error("cause 0");
  for (let at = 1; at < length; at += 1) error = new Error(`cause ${String(at)}`, { cause: error });
  return error;
}

function driverError(fields: Record<string, unknown>): Error {
  return Object.assign(new Error("statement failed"), fields);
}

describe("describeException causes", () => {
  it("lists causes nearest first", () => {
    const { causes } = describeException(
      new Error("outer", { cause: new TypeError("middle", { cause: new RangeError("root") }) }),
    );

    expect(causes.map(({ type, message }) => ({ type, message }))).toEqual([
      { type: "TypeError", message: "middle" },
      { type: "RangeError", message: "root" },
    ]);
  });

  it("is empty when nothing caused the fault", () => {
    expect(describeException(new Error("alone")).causes).toEqual([]);
    expect(describeException(new Error("alone", { cause: null })).causes).toEqual([]);
    expect(describeException("boom").causes).toEqual([]);
  });

  it("stops at a cycle, whether an error causes itself or its own cause", () => {
    const itself = new Error("itself");
    itself.cause = itself;
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    first.cause = second;

    expect(describeException(itself).causes).toEqual([]);
    expect(describeException(first).causes.map(({ message }) => message)).toEqual(["second"]);
  });

  it("follows at most four causes", () => {
    expect(describeException(chainOf(50)).causes).toHaveLength(4);
  });

  it("does not change how the fault groups", () => {
    const fault = new Error("query failed");
    const alone = describeException(fault).fingerprint;
    fault.cause = driverError({ code: "23505" });

    expect(describeException(fault).fingerprint).toBe(alone);
  });

  it("describes a non-error cause without its contents", () => {
    const { causes } = describeException(new Error("outer", { cause: { secret: "customer-private-value" } }));

    expect(causes).toEqual([{ type: "object", message: "", stack: undefined }]);
  });

  it("still describes the fault when its cause cannot be read", () => {
    const unreadable = new Error("outer");
    Object.defineProperty(unreadable, "cause", {
      get: () => {
        throw new Error("nope");
      },
    });
    const hostile = new Error("inner");
    Object.defineProperty(hostile, "message", {
      get: () => {
        throw new Error("nope");
      },
    });

    expect(describeException(unreadable)).toMatchObject({ message: "outer", causes: [] });
    expect(describeException(new Error("outer", { cause: hostile }))).toMatchObject({ message: "outer", causes: [] });
  });
});

describe("describeException Postgres metadata", () => {
  it("carries the code and constraint, and none of the fields that quote a row", () => {
    const described = describeException(
      driverError({
        code: "23505",
        constraint: "account_email_uq",
        detail: "Key (email)=(customer-private-value) already exists.",
        where: "customer-private-value",
      }),
    );

    expect(described.postgres).toEqual({ code: "23505", constraint: "account_email_uq" });
    expect(JSON.stringify(described)).not.toContain("customer-private-value");
  });

  it("carries the code alone when no constraint was involved", () => {
    expect(describeException(driverError({ code: "40P01" })).postgres).toEqual({ code: "40P01" });
    expect(describeException(driverError({ code: "57014", constraint: undefined })).postgres).toEqual({
      code: "57014",
    });
  });

  it.each(["ECONNREFUSED", "EPIPE", "ORDER_NOT_FOUND", "", 23_505])("does not take %j for a SQLSTATE", (code) => {
    expect(describeException(driverError({ code, constraint: "account_email_uq" }))).not.toHaveProperty("postgres");
  });
});
