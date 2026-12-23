/**
 * What: describing a thrown value never throws, whatever its getters or
 * `Proxy` traps do, and keeps every field that can still be read.
 * Why: it runs while a failure is already being handled. Throwing there swaps
 * a diagnosable fault for the getter's own error, whose text nobody vetted.
 */

import { describe, expect, it } from "vitest";

import { describeException } from "./describe-exception.js";

function refuse(): never {
  throw new Error("SECRET_LEAK");
}

/** An error whose `property` throws when read. */
function refusing(property: PropertyKey): Error {
  const error = new RangeError("readable message");
  error.stack = "RangeError: readable message\n    at place (/app/main.cjs:1:1)";
  return Object.defineProperty(error, property, { enumerable: true, get: refuse });
}

const READABLE = {
  type: "RangeError",
  message: "readable message",
  stack: "RangeError: readable message\n    at place (/app/main.cjs:1:1)",
  causes: [],
};

describe("describeException on an error that cannot be read", () => {
  it.each([
    ["name", { ...READABLE, type: "UnreadableError" }],
    ["message", { ...READABLE, message: "" }],
    ["stack", { ...READABLE, stack: undefined }],
    ["cause", READABLE],
    ["code", READABLE],
    ["constraint", READABLE],
    ["toString", READABLE],
    [Symbol.toStringTag, READABLE],
    [Symbol.toPrimitive, READABLE],
  ])("replaces only what a throwing %s hides", (property, expected) => {
    const described = describeException(refusing(property));

    expect(described).toEqual({ ...expected, fingerprint: described.fingerprint });
    expect(described.fingerprint).toMatch(/^[0-9a-f]{8}$/);
  });

  it.each<[string, ProxyHandler<Error>]>([
    ["get", { get: refuse }],
    ["getPrototypeOf", { getPrototypeOf: refuse }],
    ["has", { has: refuse }],
    ["getOwnPropertyDescriptor", { getOwnPropertyDescriptor: refuse, ownKeys: refuse }],
    ["every", { get: refuse, getPrototypeOf: refuse, has: refuse, getOwnPropertyDescriptor: refuse, ownKeys: refuse }],
  ])("describes a proxy whose %s trap throws", (_trap, handler) => {
    const described = describeException(new Proxy(new Error("target"), handler));

    expect(described.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(described.causes).toEqual([]);
    expect(JSON.stringify(described)).not.toContain("SECRET_LEAK");
  });

  it("describes a revoked proxy", () => {
    const { proxy, revoke } = Proxy.revocable(new Error("target"), {});
    revoke();

    expect(describeException(proxy)).toMatchObject({ type: "UnreadableError", message: "", stack: undefined });
  });

  it("keeps the fault when its cause is a hostile proxy", () => {
    const cause = new Proxy(new Error("inner"), { getPrototypeOf: refuse });

    expect(describeException(new Error("outer", { cause }))).toMatchObject({ message: "outer", causes: [] });
  });

  it("does not pass on a name, message or stack that is not text", () => {
    const error = Object.defineProperties(new Error("replaced"), {
      name: { value: { secret: "customer-private-value" } },
      message: { value: { secret: "customer-private-value" } },
      stack: { value: { secret: "customer-private-value" } },
    });

    expect(describeException(error)).toMatchObject({ type: "UnreadableError", message: "", stack: undefined });
  });
});
