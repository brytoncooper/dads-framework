import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "./policy-model.js";
import { DemandPlan, type DemandPlanContext } from "./demand-plan.js";
import { flattenAssociative } from "./expression-sharing.js";
import type { PermissionCyclePlan } from "./permission-cycles.js";
import { permissionPossibility } from "./permission-possibility.js";
import type { LazySqlParam, QueryBuilder } from "./policy-sql.js";
import { generatorFirst } from "./wildcard-generation.js";

/** The bound subject of an actor-first plan, as SQL. */
export type PerRowSubject = { readonly entity: string; readonly kind: string; readonly id: string };

const ROW = "generated_row";

/**
 * Decides `&` and `-` operands of an actor-first plan only for the rows its
 * generator produced. Each operand becomes a demand root seeded from the
 * generator CTE, so a wildcard operand is probed by primary key per row and
 * never enumerates the namespace through `subject_reachable`.
 */
export class PerRowOperands {
  readonly #context: Omit<DemandPlanContext, "aliasPrefix">;
  readonly #subject: PerRowSubject;
  // One plan per decision: a shared plan could make one root's seed depend on
  // another root's proven rows through a common node, a cycle PostgreSQL rejects.
  readonly #plans: DemandPlan[] = [];

  constructor(
    model: AuthorizationModelDefinition,
    cycles: PermissionCyclePlan,
    builder: QueryBuilder,
    namespace: LazySqlParam,
    literal: (value: string) => string,
    subject: PerRowSubject,
  ) {
    this.#subject = subject;
    this.#context = {
      model,
      cycles,
      builder,
      namespace,
      literal,
      possible: permissionPossibility(model, [subject.entity]),
    };
  }

  /** `include - excluded` over the include CTE's rows, or undefined when nothing can be excluded. */
  excludeBody(entity: string, include: string, excluded: CompiledPermissionExpression): string | undefined {
    if (!this.#context.possible.expression(entity, excluded)) return undefined;
    return `SELECT ${ROW}.resource_kind, ${ROW}.resource_id FROM ${include} ${ROW} WHERE NOT ${this.#holds(entity, excluded, include)}`;
  }

  /**
   * `a & b & ...`: one operand that need not come from a wildcard generates
   * rows (compiled by `generate`); the rest are decided per generated row.
   */
  allOf(
    entity: string,
    expressions: readonly CompiledPermissionExpression[],
    generate: (expression: CompiledPermissionExpression) => string | null,
  ): { readonly generated: string; readonly body: string | undefined } | null {
    const [generator, ...rest] = generatorFirst(this.#context.model, entity, flattenAssociative("all-of", expressions));
    if (generator === undefined || rest.some((operand) => !this.#context.possible.expression(entity, operand))) {
      return null;
    }
    const generated = generate(generator);
    if (generated === null) return null;
    if (rest.length === 0) return { generated, body: undefined };
    const holds = rest.map((operand) => this.#holds(entity, operand, generated));
    return {
      generated,
      body: `SELECT ${ROW}.resource_kind, ${ROW}.resource_id FROM ${generated} ${ROW} WHERE ${holds.join(" AND ")}`,
    };
  }

  /** Every decision's demand CTEs. Call once, after the actor-first plan is compiled. */
  ctes(): readonly string[] {
    return this.#plans.flatMap((plan) => plan.ctes());
  }

  #holds(entity: string, expression: CompiledPermissionExpression, generator: string): string {
    const plan = new DemandPlan({ ...this.#context, aliasPrefix: `r${String(this.#plans.length)}_` });
    const seed = `SELECT ${this.#subject.kind}::text AS subject_kind, ${this.#subject.id}::text AS subject_id, resource_id FROM ${generator}`;
    const proven = plan.rootExpression(entity, expression, seed);
    if (proven === null) return "false";
    this.#plans.push(plan);
    return `EXISTS (SELECT 1 FROM ${proven} proven_row WHERE proven_row.resource_id = ${ROW}.resource_id)`;
  }
}
