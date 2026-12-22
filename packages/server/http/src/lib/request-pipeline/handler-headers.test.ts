import { expect, it } from "vitest";
import { z } from "zod";

import { buildTestApp, dataBodyOf } from "../../testing/index.js";
import { publicAccess } from "../route/access.js";
import { deleteRoute } from "../route/delete-route.js";
import { getRoute } from "../route/get-route.js";
import { routeGroup } from "../route/route-group.js";

const seenSchema = z.object({ version: z.string().nullable() });

it("hands every typed handler the request's headers under lowercase names", async () => {
  const deleted: unknown[] = [];
  const app = await buildTestApp({
    routes: routeGroup("Clients", [
      getRoute({
        path: "/client",
        summary: "Read the client's version",
        access: publicAccess(),
        response: seenSchema,
        handler: ({ headers }) => {
          const version = headers["x-client-version"];
          return { version: typeof version === "string" ? version : null };
        },
      }),
      deleteRoute({
        path: "/client",
        summary: "Forget the client",
        access: publicAccess(),
        handler: ({ headers }) => {
          deleted.push(headers["x-installation-id"]);
        },
      }),
    ]),
  });
  try {
    const sent = await app.inject({ method: "GET", url: "/client", headers: { "X-Client-Version": "4.2.0" } });
    expect(dataBodyOf(sent, seenSchema)).toEqual({ version: "4.2.0" });
    const silent = await app.inject({ method: "GET", url: "/client" });
    expect(dataBodyOf(silent, seenSchema)).toEqual({ version: null });
    await app.inject({ method: "DELETE", url: "/client", headers: { "X-Installation-Id": "install-1" } });
    expect(deleted).toEqual(["install-1"]);
  } finally {
    await app.close();
  }
});
