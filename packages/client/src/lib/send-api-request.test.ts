import { afterEach, describe, expect, it, vi } from "vitest";

import { ACCESS_REFUSAL_HEADER, REQUEST_ID_HEADER } from "@dads-framework/core/contract";

import {
  ApiError,
  NetworkError,
  UnauthorizedError,
  onApiExchange,
  onUnauthorizedResponse,
  sendApiRequest,
  type ApiExchange,
  type ApiRequestDispatch,
} from "../index.js";

const dispatch: ApiRequestDispatch = {
  path: "/api/records",
  method: "GET",
  body: undefined,
  search: undefined,
  signal: undefined,
};

const subscriptions: (() => void)[] = [];

afterEach(() => {
  for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
  vi.unstubAllGlobals();
});

function stubFetch(answer: () => Promise<Response>) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(answer);
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function recordExchanges(): ApiExchange[] {
  const exchanges: ApiExchange[] = [];
  subscriptions.push(onApiExchange((exchange) => exchanges.push(exchange)));
  return exchanges;
}

function countUnauthorized() {
  const listener = vi.fn();
  subscriptions.push(onUnauthorizedResponse(listener));
  return listener;
}

describe("sendApiRequest", () => {
  it("returns the accepted response and sends a bare request", async () => {
    const response = new Response("ok");
    const fetch = stubFetch(() => Promise.resolve(response));

    await expect(sendApiRequest(dispatch)).resolves.toBe(response);

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("/api/records");
    expect(init?.credentials).toBe("include");
    expect(init).not.toHaveProperty("body");
    expect(init).not.toHaveProperty("signal");
    const headers = new Headers(init?.headers);
    expect(headers.get("Accept")).toBe("application/json");
    expect(headers.has("Content-Type")).toBe(false);
    expect(headers.get(REQUEST_ID_HEADER)).toMatch(/[0-9a-f-]{36}/);
  });

  it("sends the query, JSON body, signal, headers, and media type", async () => {
    const fetch = stubFetch(() => Promise.resolve(new Response("ok")));
    const controller = new AbortController();

    await sendApiRequest({
      ...dispatch,
      method: "POST",
      body: { name: "one" },
      search: new URLSearchParams({ page: "2" }),
      signal: controller.signal,
      headers: { "x-local": "yes" },
      accept: "text/csv",
    });

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("/api/records?page=2");
    expect(init?.body).toBe('{"name":"one"}');
    expect(init?.signal).toBe(controller.signal);
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Accept")).toBe("text/csv");
    expect(headers.get("x-local")).toBe("yes");
  });

  it("rejects a refused response with the typed error and reports the exchange", async () => {
    stubFetch(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { code: "DENIED", message: "No" } }), {
          status: 403,
          headers: { [ACCESS_REFUSAL_HEADER]: "1" },
        }),
      ),
    );
    const exchanges = recordExchanges();
    const unauthorized = countUnauthorized();

    const failure = sendApiRequest(dispatch);

    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({ status: 403, code: "DENIED" });
    expect(exchanges).toMatchObject([{ method: "GET", path: "/api/records", status: 403 }]);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("announces a 401 even when the body is not an error envelope", async () => {
    stubFetch(() => Promise.resolve(new Response("<html>", { status: 401 })));
    const unauthorized = countUnauthorized();

    await expect(sendApiRequest(dispatch)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(unauthorized).toHaveBeenCalledOnce();
  });

  it("converts a transport failure to NetworkError and reports no status", async () => {
    const cause = new TypeError("offline");
    stubFetch(() => Promise.reject(cause));
    const exchanges = recordExchanges();

    const failure = sendApiRequest(dispatch);

    await expect(failure).rejects.toBeInstanceOf(NetworkError);
    await expect(failure).rejects.toMatchObject({ cause });
    expect(exchanges).toMatchObject([{ status: null, refusedForAccess: false }]);
  });

  it("passes an abort through without reporting an exchange", async () => {
    const abort = new DOMException("Aborted", "AbortError");
    stubFetch(() => Promise.reject(abort));
    const exchanges = recordExchanges();

    await expect(sendApiRequest(dispatch)).rejects.toBe(abort);
    expect(exchanges).toEqual([]);
  });
});
