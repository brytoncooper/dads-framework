import { describe, expect, it } from "vitest";
import { BoundedTemplateCache } from "./bounded-template-cache.js";
import { deriveQueryTemplate, sentinelString, type QueryTemplateAdapter } from "./query-template.js";

type Query = { readonly text: string; readonly values: readonly unknown[] };
type Slots = { readonly id: string };

const adapter: QueryTemplateAdapter<Query> = {
  text: (query) => query.text,
  values: (query) => query.values,
  withValues: (query, values) => ({ ...query, values }),
  sameShape: (left, right) => left.text === right.text,
};
const sentinels: readonly [Slots, Slots] = [{ id: sentinelString("A", "id") }, { id: sentinelString("B", "id") }];

describe("deriveQueryTemplate", () => {
  it("keeps a template only when per-call inputs are pure parameters", () => {
    const template = deriveQueryTemplate(
      (slots: Slots) => ({ text: "SELECT $1, $2", values: ["kind", slots.id] }),
      sentinels,
      adapter,
    );
    expect(template.kind).toBe("template");
    if (template.kind === "template") expect([...template.slots]).toEqual([[1, "id"]]);
  });

  it("refuses inputs inlined into SQL text", () => {
    const inlined = deriveQueryTemplate(
      (slots: Slots) => ({ text: `SELECT '${slots.id}'`, values: [] }),
      sentinels,
      adapter,
    );
    expect(inlined.kind).toBe("uncacheable");
  });

  it("refuses inputs that change the text or the parameter layout", () => {
    const branching = deriveQueryTemplate(
      (slots: Slots) => ({ text: slots.id.endsWith("A-id") ? "SELECT 1" : "SELECT 2", values: [] }),
      sentinels,
      adapter,
    );
    expect(branching.kind).toBe("uncacheable");
    const derived = deriveQueryTemplate(
      (slots: Slots) => ({ text: "SELECT $1", values: [[slots.id, "x"]] }),
      sentinels,
      adapter,
    );
    expect(derived.kind).toBe("uncacheable");
    const counted = deriveQueryTemplate(
      (slots: Slots) => ({ text: "SELECT $1", values: [slots.id.length] }),
      [{ id: "a" }, { id: "bb" }],
      adapter,
    );
    expect(counted.kind).toBe("uncacheable");
  });

  it("records absence only when both compilations are absent", () => {
    expect(deriveQueryTemplate(() => undefined, sentinels, adapter).kind).toBe("absent");
    const mixed = deriveQueryTemplate(
      (slots: Slots) => (slots === sentinels[0] ? undefined : { text: "x", values: [] }),
      sentinels,
      adapter,
    );
    expect(mixed.kind).toBe("uncacheable");
  });
});

describe("BoundedTemplateCache", () => {
  it("binds repeat calls without recompiling and hands out fresh value arrays", () => {
    const cache = new BoundedTemplateCache<Slots, Query>(adapter, sentinels);
    let compilations = 0;
    const compile = (slots: Slots): Query => {
      compilations += 1;
      return { text: "SELECT $1, $2", values: [["const"], slots.id] };
    };
    const first = cache.resolve("k", { id: "one" }, compile);
    expect(compilations).toBe(2);
    const second = cache.resolve("k", { id: "two" }, compile);
    expect(compilations).toBe(2);
    expect(first).toEqual({ text: "SELECT $1, $2", values: [["const"], "one"] });
    expect(second).toEqual({ text: "SELECT $1, $2", values: [["const"], "two"] });
    expect(first?.values).not.toBe(second?.values);
    expect(first?.values[0]).not.toBe(second?.values[0]);
    expect(cache.stats).toEqual({ derivations: 1, hits: 1, directCompilations: 0 });
  });

  it("compiles uncacheable shapes directly on every call", () => {
    const cache = new BoundedTemplateCache<Slots, Query>(adapter, sentinels);
    const compile = (slots: Slots): Query => ({ text: `SELECT '${slots.id}'`, values: [] });
    expect(cache.resolve("k", { id: "one" }, compile)?.text).toBe("SELECT 'one'");
    expect(cache.resolve("k", { id: "two" }, compile)?.text).toBe("SELECT 'two'");
    expect(cache.stats).toEqual({ derivations: 1, hits: 1, directCompilations: 2 });
  });

  it("evicts the least recently used shape beyond capacity", () => {
    const cache = new BoundedTemplateCache<Slots, Query>(adapter, sentinels, 2);
    const compile = (slots: Slots): Query => ({ text: "SELECT $1", values: [slots.id] });
    cache.resolve("a", { id: "1" }, compile);
    cache.resolve("b", { id: "1" }, compile);
    cache.resolve("a", { id: "2" }, compile);
    cache.resolve("c", { id: "1" }, compile);
    expect(cache.size).toBe(2);
    cache.resolve("a", { id: "3" }, compile);
    expect(cache.stats.derivations).toBe(3);
    cache.resolve("b", { id: "3" }, compile);
    expect(cache.stats.derivations).toBe(4);
    expect(() => new BoundedTemplateCache<Slots, Query>(adapter, sentinels, 0)).toThrow();
  });
});
