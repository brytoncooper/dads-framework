/** One disagreement between an adapter path and the Lean oracle, kept as a minimal repro. */
export type DifferentialMismatch = {
  readonly seed: number;
  readonly path: string;
  readonly query: unknown;
  readonly expected: unknown;
  readonly actual: unknown;
};

/**
 * Records every comparison of a differential run: mismatches with enough
 * context to replay, how often each adapter path ran its shared (CTE) plan,
 * and which answers each permission produced, so a run whose permissions are
 * all-true or all-false cannot pass as proof.
 */
export class DifferentialLedger {
  readonly mismatches: DifferentialMismatch[] = [];
  readonly sharedPlans = new Map<string, number>();
  readonly #answers = new Map<string, Set<boolean>>();
  comparisons = 0;

  compare(seed: number, path: string, query: unknown, expected: unknown, actual: unknown): void {
    this.comparisons += 1;
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      this.mismatches.push({ seed, path, query, expected, actual });
    }
  }

  answer(permissionIdentity: string, allowed: boolean): void {
    const seen = this.#answers.get(permissionIdentity) ?? new Set<boolean>();
    seen.add(allowed);
    this.#answers.set(permissionIdentity, seen);
  }

  countShared(path: string, sql: string, marker: string): void {
    if (sql.includes(marker)) this.sharedPlans.set(path, (this.sharedPlans.get(path) ?? 0) + 1);
  }

  /** Permission identities that only ever answered one way across the run. */
  vacuous(identities: readonly string[]): readonly string[] {
    return identities.filter((identity) => (this.#answers.get(identity)?.size ?? 0) < 2);
  }

  summary(): Record<string, unknown> {
    return {
      comparisons: this.comparisons,
      mismatches: this.mismatches.length,
      sharedPlans: Object.fromEntries(this.sharedPlans),
    };
  }
}
