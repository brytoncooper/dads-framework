import { bindQueryTemplate, deriveQueryTemplate, type QueryTemplate } from "./query-template.js";
import type { QueryTemplateAdapter, TemplateSlots } from "./query-template.js";

/**
 * Default number of distinct query shapes retained per operation and policy.
 * A miss compiles twice, so the bound sits well above a large schema's working
 * set (hundreds of permissions times a few subject types) to avoid thrashing.
 */
export const DEFAULT_TEMPLATE_CACHE_CAPACITY = 2_048;

export type TemplateCacheStats = {
  /** Template derivations, each compiling the query twice with sentinels. */
  readonly derivations: number;
  /** Calls answered by a retained template (or retained absence). */
  readonly hits: number;
  /** Calls compiled directly because their shape cannot be templated. */
  readonly directCompilations: number;
};

/**
 * A bounded least-recently-used store of query templates for one operation,
 * keyed by the structural inputs that determine SQL text. Per-call inputs
 * never enter a key: they are bound into a fresh values array on every call.
 */
export class BoundedTemplateCache<Slots extends TemplateSlots, Result> {
  readonly #adapter: QueryTemplateAdapter<Result>;
  readonly #sentinels: readonly [Slots, Slots];
  readonly #capacity: number;
  readonly #entries = new Map<string, QueryTemplate<Result>>();
  #derivations = 0;
  #hits = 0;
  #directCompilations = 0;

  constructor(
    adapter: QueryTemplateAdapter<Result>,
    sentinels: readonly [Slots, Slots],
    capacity = DEFAULT_TEMPLATE_CACHE_CAPACITY,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new Error("Postgres query template cache capacity must be a positive integer");
    }
    this.#adapter = adapter;
    this.#sentinels = sentinels;
    this.#capacity = capacity;
  }

  get stats(): TemplateCacheStats {
    return { derivations: this.#derivations, hits: this.#hits, directCompilations: this.#directCompilations };
  }

  get size(): number {
    return this.#entries.size;
  }

  /**
   * Returns the query for `actual`, compiling only when no template is retained
   * for `key`. `key` must capture every structural input of `compile`; only
   * the slots may vary between calls that share a key.
   */
  resolve(key: string, actual: Slots, compile: (slots: Slots) => Result | undefined): Result | undefined {
    const template = this.#lookup(key, compile);
    if (template.kind === "absent") return undefined;
    if (template.kind === "uncacheable") {
      this.#directCompilations += 1;
      return compile(actual);
    }
    return bindQueryTemplate(template, actual, this.#adapter);
  }

  #lookup(key: string, compile: (slots: Slots) => Result | undefined): QueryTemplate<Result> {
    const cached = this.#entries.get(key);
    if (cached !== undefined) {
      this.#entries.delete(key);
      this.#entries.set(key, cached);
      this.#hits += 1;
      return cached;
    }
    const derived = deriveQueryTemplate(compile, this.#sentinels, this.#adapter);
    this.#derivations += 1;
    this.#entries.set(key, derived);
    if (this.#entries.size > this.#capacity) {
      const oldest = this.#entries.keys().next();
      if (oldest.done !== true) this.#entries.delete(oldest.value);
    }
    return derived;
  }
}
