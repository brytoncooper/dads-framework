import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { permissionToken } from "@dads-framework/access";
import { FakeAuthorization } from "@dads-framework/access/testing";
import { ACCESS_REFUSAL_HEADER } from "@dads-framework/core/contract";

import { buildTestApp, type TestApp } from "../../testing/index.js";
import { isInAudience } from "../audience.js";
import { createHttpApp } from "../create-http-app.js";
import { fromFixed, publicAccess, requires, requireSession, type RouteAccess } from "../route/access.js";
import type { RouteCapabilities } from "../route/capabilities.js";
import { defineRawRoute } from "../route/define-raw-route.js";
import { getRoute } from "../route/get-route.js";
import { routeGroup } from "../route/route-group.js";
import type { SubjectResolver } from "./enforce-access.js";
import { registerRoutes } from "./register-routes.js";

/** `x-audiences` lists what the resolver says the caller is in; absent, it says nothing. */
const subjects: SubjectResolver = {
  resolve: () => Promise.resolve(null),
  resolveWithMethod: (request) => {
    const audiences = request.headers["x-audiences"];
    if (request.headers["x-anonymous"] === "1") return Promise.resolve(null);
    return Promise.resolve({
      subject: { type: "user", id: "user-1" },
      method: "session-cookie",
      ...(typeof audiences === "string" ? { audiences: audiences.split(" ") } : {}),
    });
  },
};

const handler = vi.fn(() => ({ ok: true }));
let app: TestApp | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  handler.mockClear();
});

function reportRoute(access: Exclude<RouteAccess, { kind: "visibility" | "scoped" }>) {
  return getRoute({
    path: "/report",
    summary: "Read the report",
    access,
    response: z.object({ ok: z.boolean() }),
    handler,
  });
}

async function statusFor(capabilities: RouteCapabilities, headers: Record<string, string>): Promise<number> {
  app = await buildTestApp({
    routes: routeGroup("Reports", capabilities, [reportRoute(requireSession())]),
    subjects,
  });
  return (await app.inject({ method: "GET", url: "/report", headers })).statusCode;
}

describe("route audience", () => {
  it("serves a caller in the audience and hides the route from everyone else", async () => {
    const staffOnly = { audience: "platform-staff" } as const;
    app = await buildTestApp({
      routes: routeGroup("Reports", staffOnly, [reportRoute(requireSession())]),
      subjects,
    });
    const ask = (headers: Record<string, string>) => app?.inject({ method: "GET", url: "/report", headers });

    expect((await ask({ "x-audiences": "customer platform-staff" }))?.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    for (const headers of [{ "x-audiences": "customer" }, {}]) {
      const refused = await ask(headers);
      expect(refused?.statusCode).toBe(404);
      expect(refused?.headers).toHaveProperty(ACCESS_REFUSAL_HEADER);
      expect(refused?.body).toContain("RESOURCE_NOT_FOUND");
    }
    expect((await ask({ "x-anonymous": "1" }))?.statusCode).toBe(401);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("accepts any one of several audiences, of any name", async () => {
    expect(await statusFor({ audience: ["partner", "auditor"] }, { "x-audiences": "auditor" })).toBe(200);
  });

  it("never stands in for the route's own access check", async () => {
    app = await buildTestApp({
      routes: routeGroup("Reports", { audience: "platform-staff" }, [
        reportRoute(requires(permissionToken("reports/report", "view"), fromFixed("r1"))),
      ]),
      subjects,
      authorization: new FakeAuthorization(),
    });
    const refused = await app.inject({
      method: "GET",
      url: "/report",
      headers: { "x-audiences": "platform-staff" },
    });
    expect(refused.statusCode).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it("guards a raw route the same way", async () => {
    const rawHandler = vi.fn();
    app = await buildTestApp({
      routes: routeGroup("Reports", { audience: "platform-staff" }, [
        defineRawRoute({
          method: "GET",
          path: "/export",
          summary: "Export",
          access: requireSession(),
          openapi: {},
          handler: rawHandler,
        }),
      ]),
      subjects,
    });
    expect((await app.inject({ method: "GET", url: "/export" })).statusCode).toBe(404);
    expect(rawHandler).not.toHaveBeenCalled();
  });

  it("refuses to register an audience on a public route or app-wide", async () => {
    await expect(
      buildTestApp({ routes: routeGroup("Reports", { audience: "partner" }, [reportRoute(publicAccess())]) }),
    ).rejects.toThrow(/declares an audience on a public route/);

    const http = await createHttpApp({ nodeEnv: "test", trustedOrigins: [], logger: false });
    expect(() => {
      registerRoutes(http, {
        routes: [],
        subjects,
        authorization: new FakeAuthorization(),
        capabilities: { audience: "partner" },
      });
    }).toThrow(/capabilities\.audience is not allowed/);
    await http.close();
  });
});

describe("isInAudience", () => {
  it("admits everyone without a requirement and no one to an empty one", () => {
    expect(isInAudience(undefined, undefined)).toBe(true);
    expect(isInAudience([], ["platform-staff"])).toBe(false);
  });
});
