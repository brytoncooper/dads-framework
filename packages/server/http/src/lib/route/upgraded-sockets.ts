import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";

/** Close code for a server going away (deploy, shutdown). */
const GOING_AWAY = 1001;

/**
 * How long a peer gets to answer the 1001 before its connection is destroyed.
 * A live peer answers in milliseconds. One behind a dead link, a stuck proxy
 * or a half-open TCP connection never does, and Node's `server.close()` waits
 * on an upgraded connection without ever closing it.
 */
export const DEFAULT_WEB_SOCKET_CLOSE_GRACE_MS = 2_000;

/** Maximum signed 32-bit timer delay supported by Node's `setTimeout`. */
const MAX_WEB_SOCKET_CLOSE_GRACE_MS = 2_147_483_647;

/** Validates the WebSocket shutdown grace duration: finite and in `[0, 2^31 - 1]`. */
export function validateCloseGraceMs(closeGraceMs: number): number {
  if (!Number.isFinite(closeGraceMs) || closeGraceMs < 0 || closeGraceMs > MAX_WEB_SOCKET_CLOSE_GRACE_MS) {
    throw new RangeError(
      `webSocketCloseGraceMs must be a finite number between 0 and ${String(MAX_WEB_SOCKET_CLOSE_GRACE_MS)}, got ${String(closeGraceMs)}.`,
    );
  }
  return closeGraceMs;
}

/**
 * One app's upgraded connections, from the moment Node hands one over until it
 * closes: accepted as a WebSocket, refused (its 401 or 404 written, waiting on
 * the peer to hang up), or still in its handler. Draining ends all three.
 */
export class UpgradedSockets {
  private readonly connections = new Set<Duplex>();
  private readonly open = new Set<WebSocket>();
  private closing = false;

  constructor(private readonly closeGraceMs: number) {
    validateCloseGraceMs(closeGraceMs);
  }

  /** Follows one upgraded connection. One that arrives mid-shutdown gets the same grace as the rest. */
  track(connection: Duplex): void {
    this.connections.add(connection);
    connection.once("close", () => this.connections.delete(connection));
    if (this.closing) void this.closedWithinGrace(connection);
  }

  /** Whether an accepted WebSocket may open. Once the app is closing it is told 1001 instead. */
  admit(socket: WebSocket): boolean {
    if (this.closing) {
      socket.close(GOING_AWAY, "server closing");
      return false;
    }
    this.open.add(socket);
    socket.once("close", () => this.open.delete(socket));
    return true;
  }

  /** Says 1001 to every open WebSocket, then resolves once every connection has closed or been destroyed. */
  async drain(): Promise<void> {
    this.closing = true;
    for (const socket of this.open) socket.close(GOING_AWAY, "server closing");
    await Promise.all([...this.connections].map((connection) => this.closedWithinGrace(connection)));
  }

  private closedWithinGrace(connection: Duplex): Promise<void> {
    return new Promise((resolve) => {
      if (connection.destroyed) {
        resolve();
        return;
      }
      const destroy = setTimeout(() => connection.destroy(), this.closeGraceMs);
      connection.once("close", () => {
        clearTimeout(destroy);
        resolve();
      });
    });
  }
}
