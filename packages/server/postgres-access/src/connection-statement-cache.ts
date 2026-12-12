import type { PreparedCheckLimits } from "./prepared-statement-limits.js";

/** How one query runs on its connection. */
export type StatementAdmission =
  | {
      readonly kind: "named";
      readonly name: string;
      /** Names to DEALLOCATE on this connection before `name` is used. */
      readonly evicted: readonly string[];
    }
  | { readonly kind: "unnamed" };

export type ConnectionStatementStats = {
  readonly statements: number;
  readonly bytes: number;
  /** SQL bytes of evicted statements whose names the driver still remembers. */
  readonly retiredBytes: number;
  readonly closed: boolean;
};

type Entry = { readonly name: string; readonly bytes: number };

/**
 * Retired names cost only driver-side memory (their SQL text), far less than
 * the backend memory a resident statement holds, so churn may retire several
 * budgets' worth before admission stops.
 */
export const RETIRED_BUDGET_MULTIPLE = 4;

/**
 * Least-recently-used accounting of the named statements on ONE connection,
 * keyed by full SQL text. A name is issued once per connection and never
 * reused, so two texts can never share a name even across eviction and
 * readmission. The driver keeps its own name-to-text record of every statement
 * it parsed and offers no way to forget one; evicted texts therefore count as
 * retired bytes. Once those reach RETIRED_BUDGET_MULTIPLE times
 * `maxBytesPerConnection` the cache admits nothing new (`exhausted`): it keeps
 * naming its resident statements and runs every other text unnamed. A working
 * set larger than the budget therefore degrades to a fixed resident set after
 * bounded churn, instead of evicting forever or closing the connection.
 */
export class ConnectionStatementCache {
  readonly #limits: PreparedCheckLimits;
  readonly #nameFor: (sequence: number) => string;
  readonly #entries = new Map<string, Entry>();
  readonly #textByName = new Map<string, string>();
  #bytes = 0;
  #retiredBytes = 0;
  #sequence = 0;
  #closed = false;

  constructor(limits: PreparedCheckLimits, nameFor: (sequence: number) => string) {
    this.#limits = limits;
    this.#nameFor = nameFor;
  }

  get stats(): ConnectionStatementStats {
    return {
      statements: this.#entries.size,
      bytes: this.#bytes,
      retiredBytes: this.#retiredBytes,
      closed: this.#closed,
    };
  }

  /** True once retired names reach their budget; no new text is admitted. */
  get exhausted(): boolean {
    return this.#retiredBytes >= RETIRED_BUDGET_MULTIPLE * this.#limits.maxBytesPerConnection;
  }

  /** Stop naming statements on this connection; every later query runs unnamed. */
  close(): void {
    this.#closed = true;
  }

  admit(text: string): StatementAdmission {
    if (this.#closed) return { kind: "unnamed" };
    const cached = this.#entries.get(text);
    if (cached !== undefined) {
      // A name maps back to exactly one text, or it is never sent.
      if (this.#textByName.get(cached.name) !== text) return { kind: "unnamed" };
      this.#entries.delete(text);
      this.#entries.set(text, cached);
      return { kind: "named", name: cached.name, evicted: [] };
    }
    const bytes = Buffer.byteLength(text);
    if (bytes > this.#limits.maxStatementBytes || this.exhausted) return { kind: "unnamed" };
    const name = this.#nameFor(this.#sequence);
    this.#sequence += 1;
    // Retired names stay recorded, as they do in the driver. Sending one name
    // for two texts either fails in the driver or, in a driver without that
    // check, executes the other text's plan: an authorization bug.
    if (this.#textByName.has(name)) return { kind: "unnamed" };
    const evicted = this.#evictFor(bytes);
    this.#entries.set(text, { name, bytes });
    this.#textByName.set(name, text);
    this.#bytes += bytes;
    return { kind: "named", name, evicted };
  }

  /** Whether admitting `bytes` more would require evicting at least one entry. */
  #mustEvict(bytes: number): boolean {
    return (
      this.#entries.size >= this.#limits.maxStatementsPerConnection ||
      this.#bytes + bytes > this.#limits.maxBytesPerConnection
    );
  }

  #evictFor(bytes: number): readonly string[] {
    const evicted: string[] = [];
    while (this.#mustEvict(bytes)) {
      const oldest = this.#entries.entries().next();
      if (oldest.done === true) break;
      const [text, entry] = oldest.value;
      this.#entries.delete(text);
      this.#bytes -= entry.bytes;
      this.#retiredBytes += entry.bytes;
      evicted.push(entry.name);
    }
    return evicted;
  }
}
