/**
 * What: with the real app and pino writing, an error that throws when it is
 * read is answered with the masked 500, logged, noted and reported.
 * Why: anything thrown inside the error handler is answered by Fastify's own
 * one, which puts that error's message on the wire.
 */
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { FakeAuthorization } from "@dads-framework/access/testing";
import { conflict, DomainError } from "@dads-framework/core/errors";
import { FakeDiagnosticsReporter } from "@dads-framework/core/runtime/diagnostics/testing";

import { bodyOf } from "../../testing/index.js";
import { createHttpApp } from "../create-http-app.js";
import { RequestValidationError, ServiceUnavailableError } from "../http-errors.js";
import { RequestLogSink } from "../request-log/request-log-sink.js";
import type { RequestRecord } from "../request-log/request-record.js";
import { publicAccess } from "../route/access.js";
import { defineRawRoute } from "../route/define-raw-route.js";
import { getRoute } from "../route/get-route.js";
import { routeGroup } from "../route/route-group.js";
import { registerRoutes } from "./register-routes.js";
import { withDeadline } from "./with-deadline.js";

const SECRET = "SECRET_LEAK";
const MASKED = {
  error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred", requestId: "request-1" },
};
const logLineSchema = z.looseObject({ event: z.string().optional() });

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function refuse(): never {
  throw Object.assign(new Error(SECRET), { statusCode: 400, code: SECRET });
}

function refusing<T extends object>(error: T, ...properties: readonly PropertyKey[]): T {
  for (const property of properties) Object.defineProperty(error, property, { enumerable: true, get: refuse });
  return error;
}

/** Answers `value` for the first `reads` reads of `property`, then throws. */
function refusingAfter<T extends object>(error: T, property: PropertyKey, value: unknown, reads: number): T {
  let left = reads;
  return Object.defineProperty(error, property, {
    enumerable: true,
    get: () => {
      left -= 1;
      return left < 0 ? refuse() : value;
    },
  });
}

class RecordingSink extends RequestLogSink {
  readonly rows: RequestRecord[] = [];
  override record(row: RequestRecord): void {
    this.rows.push(row);
  }
  override flush(): Promise<void> {
    return Promise.resolve();
  }
  override close(): Promise<void> {
    return Promise.resolve();
  }
}

type Broken = { readonly diagnostics?: FakeDiagnosticsReporter; readonly failLogWrite?: boolean };

/** Throws `fault` from a handler of a production app that logs, and reads back everything it left behind. */
async function outcomeOf(fault: unknown, { diagnostics = new FakeDiagnosticsReporter(), failLogWrite }: Broken = {}) {
  const lines: string[] = [];
  const sink = new RecordingSink();
  const app = await createHttpApp({
    nodeEnv: "production",
    trustedOrigins: [],
    diagnostics,
    requestLog: () => sink,
    logStream: {
      write: (line: string) => {
        if (failLogWrite === true && line.includes("unhandled.exception")) refuse();
        lines.push(line);
      },
    },
  });
  apps.push(app);
  app.get("/probe", () => {
    throw fault;
  });
  registerRoutes(app, {
    subjects: { resolve: () => Promise.resolve(null) },
    authorization: new FakeAuthorization(),
    routes: routeGroup("Probe", [
      defineRawRoute({
        method: "GET",
        path: "/routed",
        summary: "Rejects with the fault",
        access: publicAccess(),
        openapi: { responses: {} },
        handler: () => {
          throw fault;
        },
      }),
      getRoute({
        path: "/typed",
        summary: "Rejects with the fault through the typed route deadline pipeline",
        access: publicAccess(),
        response: z.object({ ok: z.boolean() }),
        handler: () => {
          throw fault;
        },
      }),
    ]),
  });
  const answer = async (url: string) => {
    const response = await app.inject({ method: "GET", url, headers: { "x-request-id": "request-1" } });
    return { status: response.statusCode, body: bodyOf(response), text: response.body };
  };
  const direct = await answer("/probe");
  const logged = lines
    .map((line) => logLineSchema.parse(JSON.parse(line)))
    .filter(({ event }) => event === "unhandled.exception");
  const captured = [...diagnostics.captured];
  const row = sink.rows[0];
  const routed = await answer("/routed");
  const typed = await answer("/typed");
  return {
    ...direct,
    logged,
    allLogText: lines.join("\n"),
    captured,
    row,
    routed,
    typed,
  };
}

const everyTrap: ProxyHandler<Error> = {
  get: refuse,
  getPrototypeOf: refuse,
  has: refuse,
  getOwnPropertyDescriptor: refuse,
  ownKeys: refuse,
  set: refuse,
  defineProperty: refuse,
  deleteProperty: refuse,
};

const validationError = new z.ZodError([]);

describe("installErrorHandling: errors that throw when read", () => {
  it.each<[string, () => unknown]>([
    ...["message", "name", "stack", "statusCode", "kind", "code", "cause", "constructor", "errors", "toJSON"].map(
      (property): [string, () => unknown] => [`throwing ${property}`, () => refusing(new Error("outer"), property)],
    ),
    ["every property throwing", () => refusing(new Error("outer"), "message", "name", "stack", "code", "cause")],
    ["statusCode 400, throwing message", () => refusing(Object.assign(new Error(), { statusCode: 400 }), "message")],
    ["statusCode that throws on its second read, 5xx", () => refusingAfter(new Error("outer"), "statusCode", 500, 1)],
    ["DomainError, throwing kind", () => refusing(conflict("TAKEN", "taken"), "kind")],
    ["DomainError, throwing code", () => refusing(conflict("TAKEN", "taken"), "code")],
    ["DomainError, throwing message", () => refusing(conflict("TAKEN", "taken"), "message")],
    ["DomainError, throwing details", () => refusing(conflict("TAKEN", "taken"), "details")],
    ["DomainError, throwing inside details", () => conflict("TAKEN", "taken", { row: refusing({}, "id") })],
    ["DomainError, details with no JSON form", () => conflict("TAKEN", "taken", { id: 1n })],
    [
      "DomainError, non-string message object",
      () =>
        Object.defineProperty(conflict("TAKEN", "taken"), "message", {
          value: { raw: "not-a-string" },
          enumerable: true,
        }),
    ],
    ["ServiceUnavailableError, throwing code", () => refusing(new ServiceUnavailableError("DOWN", "down"), "code")],
    [
      "RequestValidationError, throwing cause",
      () => refusing(new RequestValidationError("body", validationError), "cause"),
    ],
    ["cause with a throwing message", () => new Error("outer", { cause: refusing(new Error("inner"), "message") })],
    ["non-Error with throwing toString", () => ({ toString: refuse })],
    ["proxy, get trap", () => new Proxy(new Error("target"), { get: refuse })],
    ["proxy, getPrototypeOf trap", () => new Proxy(new Error("target"), { getPrototypeOf: refuse })],
    [
      "proxy, getOwnPropertyDescriptor trap",
      () => new Proxy(new Error("target"), { getOwnPropertyDescriptor: refuse, ownKeys: refuse }),
    ],
    ["proxy, every trap", () => new Proxy(new Error("target"), everyTrap)],
    ["DomainError proxy, get trap", () => new Proxy(conflict("TAKEN", "taken"), { get: refuse })],
  ])("masks, logs, notes and reports: %s", async (_name, build) => {
    const fault = build();
    const outcome = await outcomeOf(fault);

    expect(outcome.status).toBe(500);
    expect(outcome.body).toEqual(MASKED);
    expect(outcome.logged).toHaveLength(1);
    expect(outcome.row).toMatchObject({ status: 500, errorCode: "INTERNAL_ERROR" });
    expect(outcome.captured).toHaveLength(1);
    expect(outcome.captured[0]?.error === fault).toBe(true);
    expect(outcome.routed.status).toBe(500);
    expect(outcome.routed.text).not.toContain(SECRET);
    expect(outcome.typed.status).toBe(500);
    expect(outcome.typed.body).toEqual(MASKED);
    expect(outcome.typed.text).not.toContain(SECRET);
    expect(outcome.allLogText).not.toContain(SECRET);
  });

  it("answers a transport error from one read of each property", async () => {
    const fault = refusingAfter(new Error("Body is too large"), "statusCode", 413, 1);
    expect(await outcomeOf(fault)).toMatchObject({
      status: 413,
      body: { error: { code: "PAYLOAD_TOO_LARGE", message: "Body is too large" } },
      logged: [],
      captured: [],
    });
  });

  it("answers a 4xx transport error with a non-string message using the fallback text", async () => {
    const fault = Object.assign(new Error(), { statusCode: 400, message: { raw: SECRET } });
    expect(await outcomeOf(fault)).toMatchObject({
      status: 400,
      body: { error: { code: "VALIDATION_FAILED", message: "The request could not be completed" } },
      logged: [],
      captured: [],
    });
  });

  it("answers a DomainError with its own status even when statusCode throws", async () => {
    const fault = refusing(conflict("TAKEN", "taken"), "statusCode");
    expect(await outcomeOf(fault)).toMatchObject({
      status: 409,
      body: { error: { code: "TAKEN", message: "taken" } },
      logged: [],
      captured: [],
    });
  });

  it("answers a typed error from one read of each property, its details' own included", async () => {
    const details = refusingAfter({}, "slug", "acme", 1);
    const fault = refusingAfter(new DomainError("conflict", "TAKEN", "taken"), "details", details, 1);
    expect(await outcomeOf(fault)).toMatchObject({
      status: 409,
      body: { error: { code: "TAKEN", message: "taken", details: { slug: "acme" } } },
      logged: [],
      captured: [],
    });
  });

  it("answers bigint-bounded Zod validation failures with 400 VALIDATION_FAILED and no fault capture", async () => {
    const diagnostics = new FakeDiagnosticsReporter();
    const lines: string[] = [];
    const app = await createHttpApp({
      nodeEnv: "production",
      trustedOrigins: [],
      diagnostics,
      logStream: { write: (line: string) => void lines.push(line) },
    });
    apps.push(app);
    registerRoutes(app, {
      subjects: { resolve: () => Promise.resolve(null) },
      authorization: new FakeAuthorization(),
      routes: routeGroup("Bigints", [
        getRoute({
          path: "/positive",
          summary: "Requires a positive bigint query id",
          access: publicAccess(),
          query: z.object({ id: z.coerce.bigint().positive() }),
          response: z.object({ ok: z.boolean() }),
          handler: () => ({ ok: true }),
        }),
        getRoute({
          path: "/int64",
          summary: "Requires a signed 64-bit integer query id",
          access: publicAccess(),
          query: z.object({ id: z.coerce.bigint().pipe(z.int64()) }),
          response: z.object({ ok: z.boolean() }),
          handler: () => ({ ok: true }),
        }),
        getRoute({
          path: "/custom-issue",
          summary: "Emits a custom validation issue carrying Date and URL params",
          access: publicAccess(),
          query: z.object({ id: z.string() }).superRefine((_value, ctx) => {
            ctx.addIssue({
              code: "custom",
              message: "expired",
              params: {
                at: new Date("2030-01-01T00:00:00Z"),
                docs: new URL("https://a.test/x"),
              },
            });
          }),
          response: z.object({ ok: z.boolean() }),
          handler: () => ({ ok: true }),
        }),
      ]),
    });

    for (const url of ["/positive?id=0", "/int64?id=99999999999999999999"]) {
      const response = await app.inject({ method: "GET", url, headers: { "x-request-id": "request-1" } });
      expect(response.statusCode).toBe(400);
      expect(bodyOf(response)).toMatchObject({
        error: { code: "VALIDATION_FAILED", message: "Request query failed validation" },
      });
    }
    const custom = await app.inject({
      method: "GET",
      url: "/custom-issue?id=1",
      headers: { "x-request-id": "request-1" },
    });
    expect(custom.statusCode).toBe(400);
    expect(bodyOf(custom)).toMatchObject({
      error: {
        code: "VALIDATION_FAILED",
        details: {
          part: "query",
          issues: [{ params: { at: "2030-01-01T00:00:00.000Z", docs: "https://a.test/x" } }],
        },
      },
    });
    expect(lines.filter((line) => line.includes("unhandled.exception"))).toEqual([]);
    expect(diagnostics.captured).toEqual([]);
  });
});

describe("withDeadline: hostile orphaned rejections", () => {
  it("drains a late hostile rejection without raising an unhandledRejection", async () => {
    const warnings: object[] = [];
    let rejectWork: (reason: unknown) => void = () => undefined;
    const work = new Promise<string>((_resolve, reject) => {
      rejectWork = reject;
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(
        withDeadline(work, 5, "/slow", {
          warn: (obj) => {
            if ("err" in obj && typeof obj.err === "object" && obj.err !== null) {
              // Simulate Pino reading err.message and throwing.
              Reflect.get(obj.err, "message");
            }
            warnings.push(obj);
          },
        }),
      ).rejects.toThrow(/exceeded 5ms/);

      rejectWork(refusing(new Error("late"), "message"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(warnings).toEqual([
        expect.objectContaining({
          event: "handler.orphaned-rejection",
          routePath: "/slow",
          serializationFailed: true,
        }),
      ]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("swallows a late rejection even when the logger throws on every write", async () => {
    let rejectWork: (reason: unknown) => void = () => undefined;
    const work = new Promise<string>((_resolve, reject) => {
      rejectWork = reject;
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(
        withDeadline(work, 5, "/slow", {
          warn: () => {
            refuse();
          },
        }),
      ).rejects.toThrow(/exceeded 5ms/);

      rejectWork(refusing(new Error("late"), "message"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("installErrorHandling: a destination that fails", () => {
  class RefusingReporter extends FakeDiagnosticsReporter {
    override captureException(): void {
      refuse();
    }
  }

  it("still masks and logs when the reporter throws", async () => {
    const outcome = await outcomeOf(new Error("outer"), { diagnostics: new RefusingReporter() });
    expect(outcome).toMatchObject({ status: 500, body: MASKED, row: { exceptionType: "Error" } });
    expect(outcome.logged).toHaveLength(1);
  });

  it("still masks and reports when the log line cannot be written", async () => {
    const outcome = await outcomeOf(new Error("outer"), { failLogWrite: true });
    expect(outcome).toMatchObject({ status: 500, body: MASKED, row: { exceptionType: "Error" } });
    expect(outcome.captured).toHaveLength(1);
  });
});
