import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { type AuditActor, currentAuditActor } from "@dads-framework/core/audit-actor";

import { createHttpApp } from "../create-http-app.js";
import { RequestLogSink } from "../request-log/request-log-sink.js";
import type { RequestRecord } from "../request-log/request-record.js";
import { requireSession } from "../route/access.js";
import type { RouteCapabilities } from "../route/capabilities.js";
import { defineRawRoute } from "../route/define-raw-route.js";
import { getRoute } from "../route/get-route.js";
import { postNoContentRoute } from "../route/post-no-content-route.js";
import { routeGroup } from "../route/route-group.js";
import type { AuditActorForSubject } from "./carry-audit-actor.js";
import type { SubjectResolver } from "./enforce-access.js";
import { registerRoutes } from "./register-routes.js";
import { IMPERSONATION_REFUSED } from "./while-impersonating.js";

const IMPERSONATION = { actorUserId: "staff-9", impersonationId: "imp-42", reason: "Ticket 17" };

/** `x-impersonated: 1` is a staff member signed in as `user-1`; otherwise it is `user-1` themselves. */
const subjects: SubjectResolver = {
  resolve: () => Promise.reject(new Error("the narrow resolver is never asked")),
  resolveWithMethod: (request) =>
    Promise.resolve({
      subject: { type: "user", id: "user-1" },
      method: "session-cookie",
      ...(request.headers["x-impersonated"] === "1" ? { impersonation: IMPERSONATION } : {}),
    }),
};

const mapsTheSubjectOnly: AuditActorForSubject = ({ authenticatedSubject, requestId }) => ({
  kind: "user",
  id: authenticatedSubject?.id ?? "",
  requestId,
});

class RecordingSink extends RequestLogSink {
  readonly rows: RequestRecord[] = [];
  constructor() {
    super(true);
  }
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

let apps: FastifyInstance[] = [];
let handled: string[] = [];
let actors: (AuditActor | undefined)[] = [];

afterEach(async () => {
  await Promise.all(apps.map((app) => app.close()));
  apps = [];
  handled = [];
  actors = [];
});

function routesOf(group: RouteCapabilities, route: RouteCapabilities = {}) {
  const ran = (name: string): void => {
    handled.push(name);
    actors.push(currentAuditActor());
  };
  return routeGroup("Account", group, [
    getRoute({
      path: "/account",
      summary: "Read the account",
      access: requireSession(),
      capabilities: route,
      response: z.object({ ok: z.boolean() }),
      handler: () => {
        ran("read");
        return { ok: true };
      },
    }),
    postNoContentRoute({
      path: "/account",
      summary: "Change the account",
      access: requireSession(),
      capabilities: route,
      handler: () => {
        ran("write");
      },
    }),
    defineRawRoute({
      method: "PUT",
      path: "/account/photo",
      summary: "Replace the photo",
      access: requireSession(),
      capabilities: route,
      openapi: {},
      handler: async ({ reply }) => {
        ran("raw write");
        await reply.status(204).send();
      },
    }),
  ]);
}

async function build(options: {
  readonly group?: RouteCapabilities;
  readonly route?: RouteCapabilities;
  readonly app?: RouteCapabilities;
  readonly auditActorForSubject?: AuditActorForSubject;
}) {
  const sink = new RecordingSink();
  const app = await createHttpApp({ nodeEnv: "test", trustedOrigins: [], logger: false, requestLog: () => sink });
  registerRoutes(app, {
    routes: routesOf(options.group ?? {}, options.route),
    subjects,
    authorization: { check: () => Promise.resolve(false) },
    auditActorForSubject: options.auditActorForSubject ?? mapsTheSubjectOnly,
    ...(options.app === undefined ? {} : { capabilities: options.app }),
  });
  await app.ready();
  apps.push(app);
  const send = async (method: "GET" | "POST" | "PUT", url: string, impersonated = true) => {
    const response = await app.inject({ method, url, headers: impersonated ? { "x-impersonated": "1" } : {} });
    return { status: response.statusCode, body: response.body };
  };
  return { send, rows: sink.rows };
}

describe("whileImpersonating", () => {
  it("refuses typed and raw writes with 403 before the handler runs", async () => {
    const { send } = await build({ group: { whileImpersonating: "refused" } });
    for (const answer of [await send("POST", "/account"), await send("PUT", "/account/photo")]) {
      expect(answer.status).toBe(403);
      expect(JSON.parse(answer.body)).toEqual({
        error: { code: IMPERSONATION_REFUSED, message: "Not available while signed in as another user" },
      });
    }
    expect(handled).toEqual([]);
  });

  it("never refuses a read, nor the user themselves", async () => {
    const { send } = await build({ group: { whileImpersonating: "refused" } });
    expect((await send("GET", "/account")).status).toBe(200);
    expect((await send("POST", "/account", false)).status).toBe(204);
    expect(handled).toEqual(["read", "write"]);
  });

  it.each<[string, RouteCapabilities, RouteCapabilities, RouteCapabilities, number]>([
    ["nothing declared", {}, {}, {}, 204],
    ["the app refuses", { whileImpersonating: "refused" }, {}, {}, 403],
    [
      "a group allows under a refusing app",
      { whileImpersonating: "refused" },
      { whileImpersonating: "allowed" },
      {},
      204,
    ],
    [
      "a route allows under a refusing group",
      {},
      { whileImpersonating: "refused" },
      { whileImpersonating: "allowed" },
      204,
    ],
  ])("resolves route over group over app: %s", async (_name, app, group, route, status) => {
    const { send } = await build({ app, group, route });
    expect((await send("POST", "/account")).status).toBe(status);
  });

  it("records the staff member acting for the user, on the handler's writes and on a refused row", async () => {
    const allowed = await build({});
    await allowed.send("POST", "/account");
    expect(actors[0]).toMatchObject({
      kind: "user",
      id: "staff-9",
      onBehalfOfUserId: "user-1",
      impersonationId: "imp-42",
      reason: "Ticket 17",
    });

    const refusing = await build({ group: { whileImpersonating: "refused" } });
    await refusing.send("POST", "/account");
    expect(refusing.rows).toEqual([
      expect.objectContaining({
        status: 403,
        decision: "denied",
        errorCode: IMPERSONATION_REFUSED,
        actorId: "staff-9",
        onBehalfOfUserId: "user-1",
        impersonationId: "imp-42",
      }),
    ]);
  });

  it("keeps the actor of a mapper that names the impersonation itself", async () => {
    const { send } = await build({
      auditActorForSubject: ({ requestId, impersonation }) => ({
        kind: "staff",
        id: impersonation?.actorUserId ?? "",
        requestId,
        ...(impersonation === undefined ? {} : { impersonationId: impersonation.impersonationId }),
      }),
    });
    await send("POST", "/account");
    expect(actors[0]).toMatchObject({ kind: "staff", id: "staff-9", impersonationId: "imp-42" });
    expect(actors[0]).not.toHaveProperty("onBehalfOfUserId");
  });

  it("leaves a request with no impersonation exactly as it was", async () => {
    const { send, rows } = await build({});
    await send("POST", "/account", false);
    expect(actors[0]).toMatchObject({ kind: "user", id: "user-1" });
    expect(Object.keys(actors[0] ?? {}).sort()).toEqual(["id", "kind", "requestId"]);
    for (const field of ["onBehalfOfUserId", "supportSessionId", "impersonationId"]) {
      expect(rows[0]).not.toHaveProperty(field);
    }
  });
});
