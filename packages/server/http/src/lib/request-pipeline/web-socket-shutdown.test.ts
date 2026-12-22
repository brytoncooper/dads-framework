import type { FastifyInstance } from "fastify";
import { connect, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { FakeAuthorization } from "@dads-framework/access/testing";
import { notFound } from "@dads-framework/core/errors";

import { createHttpApp } from "../create-http-app.js";
import { publicAccess } from "../route/access.js";
import { routeGroup } from "../route/route-group.js";
import { UpgradedSockets } from "../route/upgraded-sockets.js";
import { webSocketRoute } from "../route/web-socket-route.js";
import { registerRoutes } from "./register-routes.js";

const GRACE_MS = 100;
/** Far past the grace, far short of the 30 s a silent peer used to hold a close. */
const CLOSE_BOUND_MS = 3_000;
/** A server's close frame: 16 bytes, starting with code 1001. */
const GOING_AWAY_FRAME = Buffer.from([0x88, 0x10, 0x03, 0xe9]);

let app: FastifyInstance | undefined;
let peers: Socket[] = [];
let ended: string[] = [];
let releaseHeld: () => void = () => undefined;

afterEach(async () => {
  for (const peer of peers) peer.destroy();
  peers = [];
  ended = [];
  releaseHeld();
  await app?.close();
  app = undefined;
});

const routes = routeGroup("Channels", [
  webSocketRoute({
    path: "/open",
    summary: "Accepts at once",
    access: publicAccess(),
    openapi: {},
    handler: ({ accept }) => {
      accept((connection) => {
        connection.onClose(() => ended.push("open"));
        connection.send("hello");
      });
      return Promise.resolve();
    },
  }),
  webSocketRoute({
    path: "/refused",
    summary: "Refuses",
    access: publicAccess(),
    openapi: {},
    handler: () => Promise.reject(notFound("NOT_FOUND", "Not found")),
  }),
  webSocketRoute({
    path: "/held",
    summary: "Accepts only once released",
    access: publicAccess(),
    openapi: {},
    handler: async ({ accept }) => {
      const released = new Promise<void>((resolve) => {
        releaseHeld = resolve;
      });
      ended.push("held entered");
      await released;
      accept(() => ended.push("held opened"));
    },
  }),
]);

async function listen(): Promise<{ http: FastifyInstance; port: number }> {
  const http = await createHttpApp({
    nodeEnv: "test",
    trustedOrigins: [],
    logger: false,
    webSocketCloseGraceMs: GRACE_MS,
  });
  // Added before the routes, so it runs just before the app's own drain.
  http.addHook("preClose", (done) => {
    ended.push("closing");
    done();
  });
  registerRoutes(http, {
    routes,
    subjects: { resolve: () => Promise.resolve(null) },
    authorization: new FakeAuthorization(),
  });
  await http.listen({ port: 0, host: "127.0.0.1" });
  app = http;
  const address = http.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { http, port: address.port };
}

/**
 * A peer that sends an upgrade by hand and goes quiet for good: it answers no
 * close frame and never hangs up its half, like a dead link or a stuck proxy.
 * A `ws` client cannot stand in, because it answers the close frame itself.
 */
function silentPeer(port: number, path: string): () => Buffer {
  const chunks: Buffer[] = [];
  const peer = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
  peers.push(peer);
  peer.on("data", (chunk: Buffer) => chunks.push(chunk));
  peer.on("error", () => undefined);
  peer.write(
    [
      `GET ${path} HTTP/1.1`,
      "Host: 127.0.0.1",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${Buffer.from("the sample nonce").toString("base64")}`,
      "Sec-WebSocket-Version: 13",
      "",
      "",
    ].join("\r\n"),
  );
  return () => Buffer.concat(chunks);
}

async function until(check: () => boolean): Promise<void> {
  await expect.poll(check, { timeout: 5_000, interval: 5 }).toBe(true);
}

/** Milliseconds the app took to close, failing the test if it hangs. */
async function closeTime(http: FastifyInstance): Promise<number> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("the app is still closing"));
    }, CLOSE_BOUND_MS);
  });
  await Promise.race([http.close(), hung]);
  clearTimeout(timer);
  return performance.now() - started;
}

describe("closing an app with upgraded connections", () => {
  it("says 1001 to an open socket whose peer never answers, waits the grace, then destroys it", async () => {
    const { http, port } = await listen();
    const received = silentPeer(port, "/open");
    await until(() => received().includes("hello"));

    expect(await closeTime(http)).toBeGreaterThanOrEqual(GRACE_MS - 5);
    await until(() => received().includes(GOING_AWAY_FRAME));
    expect(ended).toEqual(["closing", "open"]);
  });

  it("does not wait on a refused upgrade whose peer never hangs up", async () => {
    const { http, port } = await listen();
    const received = silentPeer(port, "/refused");
    await until(() => received().includes("404"));
    await closeTime(http);
  });

  it("does not wait on an upgrade still in its handler, nor open it afterwards", async () => {
    const { http, port } = await listen();
    const received = silentPeer(port, "/held");
    await until(() => ended.includes("held entered"));
    const closing = closeTime(http);
    await until(() => ended.includes("closing"));
    releaseHeld();
    await closing;
    await until(() => received().includes(GOING_AWAY_FRAME));
    expect(ended).toEqual(["held entered", "closing"]);
  });

  it("accepts webSocketCloseGraceMs: 0 and destroys a silent peer immediately", async () => {
    const http = await createHttpApp({
      nodeEnv: "test",
      trustedOrigins: [],
      logger: false,
      webSocketCloseGraceMs: 0,
    });
    registerRoutes(http, {
      routes,
      subjects: { resolve: () => Promise.resolve(null) },
      authorization: new FakeAuthorization(),
    });
    await http.listen({ port: 0, host: "127.0.0.1" });
    app = http;
    const address = http.server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const received = silentPeer(address.port, "/open");
    await until(() => received().includes("hello"));
    expect(await closeTime(http)).toBeLessThan(500);
  });

  it.each([-50, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2_147_483_648])(
    "refuses invalid webSocketCloseGraceMs %s at app creation and UpgradedSockets construction",
    async (webSocketCloseGraceMs) => {
      expect(() => new UpgradedSockets(webSocketCloseGraceMs)).toThrow(RangeError);
      await expect(
        createHttpApp({
          nodeEnv: "test",
          trustedOrigins: [],
          logger: false,
          webSocketCloseGraceMs,
        }),
      ).rejects.toThrow(RangeError);
    },
  );
});
