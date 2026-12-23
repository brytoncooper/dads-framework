import { DomainError, type DomainErrorKind } from "./domain-error.js";

/**
 * The pure decision behind the kit's error handler
 * (docs/architecture/http-edge.md#errors--one-table-one-place): typed domain
 * errors map kind→status; anything else is a 500 that exposes only the
 * correlation id.
 */
export type HttpErrorEnvelope = {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    requestId?: string;
  };
};

export type HttpErrorResponse = {
  status: number;
  body: HttpErrorEnvelope;
  /** true when the original error is unexpected and must be logged with its stack */
  unexpected: boolean;
};

const KIND_TO_STATUS: Record<DomainErrorKind, number> = {
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  "not-found": 404,
  conflict: 409,
};

/** Looked up by whatever `kind` turns out to hold at runtime. */
const STATUS_BY_KIND: ReadonlyMap<unknown, number> = new Map(Object.entries(KIND_TO_STATUS));

/** Never throws: an error whose properties cannot be read is an unknown one. */
export function mapErrorToHttpResponse(error: unknown, requestId: string): HttpErrorResponse {
  return mapDomainError(error) ?? maskedResponse(requestId);
}

/** Null for anything but a readable `DomainError`. Each property is read once. */
function mapDomainError(error: unknown): HttpErrorResponse | null {
  try {
    if (!(error instanceof DomainError)) return null;
    const { kind, code, message, details } = error;
    const status = STATUS_BY_KIND.get(kind);
    if (status === undefined) return null;
    return {
      status,
      body: { error: { code, message, ...(details ? { details } : {}) } },
      unexpected: false,
    };
  } catch {
    return null;
  }
}

function maskedResponse(requestId: string): HttpErrorResponse {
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
