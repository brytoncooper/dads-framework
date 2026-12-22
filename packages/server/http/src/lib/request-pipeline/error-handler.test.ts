import Fastify from "fastify";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { conflict } from "@dads-framework/core/errors";
import { FakeDiagnosticsReporter } from "@dads-framework/core/runtime/diagnostics/testing";

import { ServiceUnavailableError } from "../http-errors.js";
import { installErrorHandling } from "./error-handler.js";

const envelopeSchema = z.object({ error: z.record(z.string(), z.unknown()) });

/** A driver's error, with the row values Postgres puts in its message and detail. */
function postgresError(code: string): Error {
  return Object.assign(new Error("secret-row-value in the driver's message"), { code, detail: "secret-row-value" });
}

/** `error` behind `depth` wrappers, as a query builder and a repository would leave it. */
function wrapped(error: Error, depth: number): Error {
  let outer = error;
  for (let level = 0; level < depth; level += 1) outer = new Error("Failed query: SELECT 1", { cause: outer });
  return outer;
}

async function answerTo(thrown: Error, diagnostics = new FakeDiagnosticsReporter()) {
  const app = Fastify({ logger: false, genReqId: () => "request-1" });
  installErrorHandling(app, { diagnostics });
  app.get("/probe", () => {
    throw thrown;
  });
  try {
    const response = await app.inject({ method: "GET", url: "/probe" });
    return { status: response.statusCode, body: response.body, ...envelopeSchema.parse(JSON.parse(response.body)) };
  } finally {
    await app.close();
  }
}

describe("installErrorHandling: Postgres timeouts and locks", () => {
  it.each([
    ["57014", 0, "QUERY_TIMED_OUT"],
    ["57014", 1, "QUERY_TIMED_OUT"],
    ["57014", 10, "QUERY_TIMED_OUT"],
    ["55P03", 0, "RESOURCE_BUSY"],
    ["55P03", 1, "RESOURCE_BUSY"],
  ])("answers SQLSTATE %s behind %i wrappers with 503 %s and none of the driver's text", async (state, depth, code) => {
    const answer = await answerTo(wrapped(postgresError(state), depth));
    expect(answer.status).toBe(503);
    expect(answer.error).toMatchObject({ code, requestId: "request-1" });
    expect(answer.body).not.toContain("secret-row-value");
    expect(answer.body).not.toContain("SELECT");
  });

  it("still reports the fault, because a slow query is an incident", async () => {
    const diagnostics = new FakeDiagnosticsReporter();
    const fault = wrapped(postgresError("57014"), 1);
    await answerTo(fault, diagnostics);
    expect(diagnostics.captured).toEqual([expect.objectContaining({ error: fault, source: "request" })]);
  });

  it("keeps a typed error's own answer when a timeout or lock caused it", async () => {
    const domain = Object.assign(conflict("ORDER_LOCKED", "Order is locked"), { cause: postgresError("55P03") });
    expect(await answerTo(domain)).toMatchObject({ status: 409, error: { code: "ORDER_LOCKED" } });

    const unavailable = Object.assign(new ServiceUnavailableError("REPORT_TIMED_OUT", "The report took too long"), {
      cause: postgresError("57014"),
    });
    expect(await answerTo(unavailable)).toMatchObject({ status: 503, error: { code: "REPORT_TIMED_OUT" } });
  });

  it("masks every other fault as 500, a cause cycle and a chain past the bound included", async () => {
    const cycle = new Error("cycle");
    cycle.cause = cycle;
    for (const fault of [postgresError("22012"), cycle, wrapped(postgresError("57014"), 11), new Error("boom")]) {
      const answer = await answerTo(fault);
      expect(answer.status).toBe(500);
      expect(answer.error).toEqual({
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
        requestId: "request-1",
      });
    }
  });

  it("masks and reports errors with hostile throwing code or cause getters without leaking their message", async () => {
    const hostileCode = new Error("outer");
    Object.defineProperty(hostileCode, "code", {
      get() {
        throw new Error("SECRET_LEAK_CODE");
      },
    });
    const hostileCause = new Error("outer");
    Object.defineProperty(hostileCause, "cause", {
      get() {
        throw new Error("SECRET_LEAK_CAUSE");
      },
    });

    for (const fault of [hostileCode, hostileCause]) {
      const diagnostics = new FakeDiagnosticsReporter();
      const answer = await answerTo(fault, diagnostics);
      expect(answer.status).toBe(500);
      expect(answer.body).not.toContain("SECRET_LEAK");
      expect(answer.error).toEqual({
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
        requestId: "request-1",
      });
      expect(diagnostics.captured).toEqual([expect.objectContaining({ error: fault, source: "request" })]);
    }
  });

  it("masks, logs, and reports hostile throwing getters even with logging enabled", async () => {
    const enumerableCode = new Error("outer");
    Object.defineProperty(enumerableCode, "code", {
      enumerable: true,
      get() {
        throw new Error("SECRET_LEAK_CODE");
      },
    });
    const ownCause = new Error("outer");
    Object.defineProperty(ownCause, "cause", {
      enumerable: true,
      get() {
        throw new Error("SECRET_LEAK_CAUSE");
      },
    });
    const innerHostileCause = new Error("inner");
    Object.defineProperty(innerHostileCause, "cause", {
      get() {
        throw new Error("SECRET_LEAK_NESTED");
      },
    });
    const nestedCause = new Error("outer", { cause: innerHostileCause });
    const timeoutWithHostileCause = Object.assign(new Error("timed out"), { code: "57014" });
    Object.defineProperty(timeoutWithHostileCause, "cause", {
      get() {
        throw new Error("SECRET_LEAK_57014");
      },
    });

    const cases: readonly (readonly [string, Error, number, string])[] = [
      ["enumerable code getter", enumerableCode, 500, "INTERNAL_ERROR"],
      ["own cause getter", ownCause, 500, "INTERNAL_ERROR"],
      ["nested cause getter", nestedCause, 500, "INTERNAL_ERROR"],
      ["57014 with hostile cause getter", timeoutWithHostileCause, 503, "QUERY_TIMED_OUT"],
    ];

    for (const [, fault, expectedStatus, expectedCode] of cases) {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk: Buffer, _encoding, done) {
          lines.push(chunk.toString("utf8"));
          done();
        },
      });
      const diagnostics = new FakeDiagnosticsReporter();
      const app = Fastify({ logger: { stream }, genReqId: () => "request-1" });
      installErrorHandling(app, { diagnostics });
      app.get("/probe", () => {
        throw fault;
      });
      try {
        const response = await app.inject({ method: "GET", url: "/probe" });
        const parsed = envelopeSchema.parse(JSON.parse(response.body));
        expect(response.statusCode).toBe(expectedStatus);
        expect(response.body).not.toContain("SECRET_LEAK");
        expect(parsed.error).toMatchObject({ code: expectedCode, requestId: "request-1" });
        expect(lines.some((line) => line.includes("unhandled.exception"))).toBe(true);
        expect(diagnostics.captured).toEqual([expect.objectContaining({ error: fault, source: "request" })]);
      } finally {
        await app.close();
      }
    }
  });
});
