/**
 * Turns one compiled query into a reusable template whose per-call inputs are
 * parameter slots. A template is derived by compiling twice with two distinct
 * sentinel sets: every value position must either equal the matching sentinel
 * in both compilations (a slot) or be structurally equal in both (a constant),
 * and everything else about the result must be identical. Any other outcome
 * means the per-call inputs influence the query beyond parameter values, so
 * the caller must compile directly instead of reusing a template.
 */
export type TemplateSlots = Readonly<Record<string, unknown>>;

/** How to read and rebuild the parameter values of one compiled result shape. */
export type QueryTemplateAdapter<Result> = {
  readonly text: (result: Result) => string;
  readonly values: (result: Result) => readonly unknown[];
  readonly withValues: (result: Result, values: unknown[]) => Result;
  /** True when everything except the parameter values is identical. */
  readonly sameShape: (left: Result, right: Result) => boolean;
};

export type QueryTemplate<Result> =
  | { readonly kind: "template"; readonly result: Result; readonly slots: ReadonlyMap<number, string> }
  | { readonly kind: "absent" }
  | { readonly kind: "uncacheable" };

/** A sentinel string for one slot; it never reaches SQL or a database. */
export function sentinelString(label: "A" | "B", name: string): string {
  return `\u0000dads-template-${label}-${name}`;
}

/** Compiles twice with distinct sentinels and keeps only a provably slot-only template. */
export function deriveQueryTemplate<Slots extends TemplateSlots, Result>(
  compile: (slots: Slots) => Result | undefined,
  sentinels: readonly [Slots, Slots],
  adapter: QueryTemplateAdapter<Result>,
): QueryTemplate<Result> {
  const [first, second] = sentinels;
  const left = compile(first);
  const right = compile(second);
  if (left === undefined || right === undefined) {
    return left === right ? { kind: "absent" } : { kind: "uncacheable" };
  }
  if (!adapter.sameShape(left, right) || mentionsSentinel(adapter.text(left), first, second)) {
    return { kind: "uncacheable" };
  }
  const slots = matchSlots(adapter.values(left), adapter.values(right), first, second);
  return slots === undefined ? { kind: "uncacheable" } : { kind: "template", result: left, slots };
}

/** Fills the template's slots into a fresh values array; constants are copied. */
export function bindQueryTemplate<Result>(
  template: { readonly result: Result; readonly slots: ReadonlyMap<number, string> },
  slots: TemplateSlots,
  adapter: QueryTemplateAdapter<Result>,
): Result {
  const values = adapter.values(template.result).map((value, index) => {
    const slot = template.slots.get(index);
    if (slot === undefined) return copyConstant(value);
    if (!(slot in slots)) throw new Error(`Postgres query template is missing slot ${slot}`);
    return slots[slot];
  });
  return adapter.withValues(template.result, values);
}

function copyConstant(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const items: readonly unknown[] = value;
  return [...items];
}

function matchSlots(
  left: readonly unknown[],
  right: readonly unknown[],
  first: TemplateSlots,
  second: TemplateSlots,
): ReadonlyMap<number, string> | undefined {
  if (left.length !== right.length) return undefined;
  const slots = new Map<number, string>();
  for (let index = 0; index < left.length; index += 1) {
    const value = left[index];
    const slot = Object.keys(first).find((name) => first[name] === value);
    if (slot !== undefined) {
      if (right[index] !== second[slot]) return undefined;
      slots.set(index, slot);
    } else if (isSentinel(value, first, second) || !sameValue(value, right[index])) {
      return undefined;
    }
  }
  return slots;
}

function isSentinel(value: unknown, first: TemplateSlots, second: TemplateSlots): boolean {
  return Object.values(first).includes(value) || Object.values(second).includes(value);
}

function mentionsSentinel(text: string, first: TemplateSlots, second: TemplateSlots): boolean {
  return [...Object.values(first), ...Object.values(second)].some(
    (sentinel) => typeof sentinel === "string" && text.includes(sentinel),
  );
}

function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => sameValue(item, right[index]));
  }
  if (Array.isArray(left) || Array.isArray(right)) return false;
  if (left === null || right === null) return left === right;
  if (typeof left === "object" || typeof right === "object") return false;
  return Object.is(left, right);
}
