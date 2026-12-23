import type { FastifyRequest } from "fastify";

import { describeException, type DiagnosticsReporter } from "@dads-framework/core/runtime/diagnostics";

import { rememberException } from "../request-log/request-outcome.js";

export type ErrorHandlingOptions = {
  /**
   * Where a fault goes besides the log line. Optional so the test
   * harness and every existing caller are unchanged; the default reports
   * nowhere, which is what a caller that never asked for one should get.
   */
  readonly diagnostics?: DiagnosticsReporter;
  readonly release?: string;
  readonly instanceId?: string;
};

/**
 * Logs, notes and reports a fault. Never throws, and one destination failing
 * does not cost the others their copy: this runs inside the error handler,
 * where a second failure would replace the masked answer with its own message.
 */
export function recordUnexpectedFailure(
  request: FastifyRequest,
  requestId: string,
  error: unknown,
  options: ErrorHandlingOptions,
): void {
  attempt(() => {
    logUnexpectedError(request, requestId, error);
  });
  // Beside the line, not instead of it: the line carries the full `err`
  // serialization a human reads, and this carries the type and
  // fingerprint a query groups by.
  attempt(() => {
    rememberException(request, describeException(error));
  });
  attempt(() => {
    options.diagnostics?.captureException({
      error,
      source: "request",
      requestId,
      ...(request.routeOptions.url === undefined ? {} : { routeId: request.routeOptions.url }),
      ...(options.release === undefined ? {} : { release: options.release }),
      ...(options.instanceId === undefined ? {} : { instanceId: options.instanceId }),
    });
  });
}

function attempt(record: () => void): void {
  try {
    record();
  } catch {
    // The client's answer matters more than this copy of the fault.
  }
}

function logUnexpectedError(request: FastifyRequest, requestId: string, error: unknown): void {
  try {
    request.log.error(
      {
        event: "unhandled.exception",
        requestId,
        err: error,
      },
      "request failed unexpectedly",
    );
  } catch {
    const summary = describeException(error);
    request.log.error(
      {
        event: "unhandled.exception",
        requestId,
        errorType: summary.type,
        errorMessage: summary.message,
        serializationFailed: true,
      },
      "request failed unexpectedly",
    );
  }
}
