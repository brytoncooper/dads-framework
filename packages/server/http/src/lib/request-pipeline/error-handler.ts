import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { type HttpErrorResponse, mapErrorToHttpResponse } from "@dads-framework/core/errors/map-error-to-http-response";

import {
  HandlerTimeoutError,
  HttpWiringError,
  RequestValidationError,
  ResponseDriftError,
  ServiceUnavailableError,
} from "../http-errors.js";
import { rememberErrorCode } from "../request-log/request-outcome.js";
import { mapPostgresUnavailability } from "./logic/map-postgres-unavailability.js";
import { type SettledErrorResponse, settleErrorBody } from "./logic/settle-error-body.js";
import { type ErrorHandlingOptions, recordUnexpectedFailure } from "./record-unexpected-failure.js";
import { requestIdOf } from "./request-id.js";

/**
 * The one place errors become HTTP at this library's edge. Library-native
 * failures are mapped first (they carry structure `mapErrorToHttpResponse`
 * cannot know about); Fastify transport errors (payload too large, malformed
 * JSON) keep their status but get the house error envelope; everything else —
 * domain errors and the unknown — delegates to the existing pure
 * `mapErrorToHttpResponse`, so the kind→status table lives in exactly one
 * file. Only what that table calls unknown is then read for a Postgres timeout
 * or lock refusal, so a typed error keeps its own answer whatever caused it.
 */

const TRANSPORT_CODES: Record<number, string> = {
  400: "VALIDATION_FAILED",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  408: "REQUEST_TIMEOUT",
};

/**
 * Fastify decorates its own errors with a 4xx/5xx statusCode. Null for a 5xx,
 * which is masked like any other fault, and for an error that cannot be read.
 */
function mapTransportError(error: unknown): HttpErrorResponse | null {
  if (typeof error !== "object" || error === null) return null;
  try {
    const status: unknown = Reflect.get(error, "statusCode");
    if (typeof status !== "number" || !(status >= 400 && status < 500)) return null;
    const message: unknown = Reflect.get(error, "message");
    return {
      status,
      body: {
        error: {
          code: TRANSPORT_CODES[status] ?? "HTTP_ERROR",
          message: typeof message === "string" ? message : "The request could not be completed",
        },
      },
      unexpected: false,
    };
  } catch {
    return null;
  }
}

/** Zod bigint range issues carry raw `bigint` bounds, which `JSON.stringify` rejects; keep `Date`/`URL`/`toJSON` intact. */
function toJsonSafeValidationIssues(issues: readonly unknown[]): unknown {
  const parsed: unknown = JSON.parse(
    JSON.stringify(issues, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value)),
  );
  return parsed;
}

function mapHttpException(error: unknown, requestId: string): HttpErrorResponse | null {
  if (error instanceof RequestValidationError) {
    return {
      status: 400,
      body: {
        error: {
          code: "VALIDATION_FAILED",
          message: `Request ${error.part} failed validation`,
          details: { part: error.part, issues: toJsonSafeValidationIssues(error.cause.issues) },
        },
      },
      unexpected: false,
    };
  }
  if (error instanceof ServiceUnavailableError) {
    return {
      status: 503,
      body: { error: { code: error.code, message: error.message } },
      unexpected: false,
    };
  }
  if (error instanceof HandlerTimeoutError) {
    return {
      status: 503,
      body: {
        error: {
          code: "HANDLER_TIMEOUT",
          message: "The request could not be completed in time",
          requestId,
        },
      },
      unexpected: true,
    };
  }
  // Response drift and wiring bugs are programming errors: the client
  // sees only a masked 500; the log carries the loud specifics.
  if (error instanceof ResponseDriftError || error instanceof HttpWiringError) {
    return {
      status: 500,
      body: {
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
          requestId,
        },
      },
      unexpected: true,
    };
  }
  return null;
}

function mapDomainOrUnknownError(error: unknown, requestId: string): HttpErrorResponse {
  const mapped = mapErrorToHttpResponse(error, requestId);
  return mapped.unexpected ? (mapPostgresUnavailability(error, requestId) ?? mapped) : mapped;
}

/**
 * What the client is told about `error`. Never throws: Fastify answers an error
 * raised in here with that error's own message, so a getter or `Proxy` trap
 * that throws would put its text on the wire.
 */
function answerFor(error: unknown, requestId: string): SettledErrorResponse {
  try {
    const mapped =
      mapHttpException(error, requestId) ?? mapTransportError(error) ?? mapDomainOrUnknownError(error, requestId);
    return { status: mapped.status, body: settleErrorBody(mapped.body), unexpected: mapped.unexpected };
  } catch {
    // With no error to read, the table gives its masked answer.
    return mapErrorToHttpResponse(undefined, requestId);
  }
}

export function installErrorHandling(app: FastifyInstance, options: ErrorHandlingOptions = {}): void {
  app.setErrorHandler((error: unknown, request: FastifyRequest, reply: FastifyReply) => {
    const requestId = requestIdOf(request);
    const answer = answerFor(error, requestId);
    if (answer.unexpected) {
      recordUnexpectedFailure(request, requestId, error, options);
    }
    // The envelope is the only place the code exists; the request row wants
    // it, and by `onResponse` the body is already on the wire.
    rememberErrorCode(request, answer.body.error.code);
    void reply.status(answer.status).send(answer.body);
  });

  app.setNotFoundHandler((request: FastifyRequest, reply: FastifyReply) => {
    rememberErrorCode(request, "NOT_FOUND");
    void reply.status(404).send({
      error: {
        code: "NOT_FOUND",
        message: `Route ${request.method} ${request.url} does not exist`,
      },
    });
  });
}
