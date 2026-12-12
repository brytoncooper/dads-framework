import type {
  AuthorizationModelDefinition,
  CompiledArrowTarget,
  CompiledPermissionExpression,
} from "./policy-model.js";
import { arrowEdge, compileDemandPredicate, type DemandPredicateContext, possibleTargets } from "./demand-predicate.js";
import { compileDemandScc, type DemandSccMember } from "./demand-recursion.js";
import { canonicalExpressionKey } from "./expression-sharing.js";
import type { PermissionCyclePlan, RecursiveSccPlan } from "./permission-cycles.js";
import type { PermissionPossibility } from "./permission-possibility.js";
import { type LazySqlParam, permissionIdentity, type QueryBuilder } from "./policy-sql.js";

export type DemandPlanContext = {
  readonly model: AuthorizationModelDefinition;
  readonly cycles: PermissionCyclePlan;
  readonly builder: QueryBuilder;
  readonly namespace: LazySqlParam;
  readonly literal: (value: string) => string;
  readonly possible: PermissionPossibility;
  /** Distinguishes this plan's CTE names from other plans in the same statement. */
  readonly aliasPrefix?: string;
};

/** One arrow occurrence whose parents a candidate of `from` needs proven. */
type ArrowUse = { readonly from: DemandNode; readonly relation: string; readonly target: CompiledArrowTarget };

type DemandNode = {
  readonly key: string;
  readonly entity: string;
  readonly expression: CompiledPermissionExpression | undefined;
  readonly scc: RecursiveSccPlan | undefined;
  readonly permission: string;
  /** `(subject_kind, subject_id, resource_id)` candidates of this node. */
  readonly need: string;
  /** `(subject_kind, subject_id, resource_id)` candidates proven to hold. */
  readonly ok: string;
  readonly seeds: string[];
  readonly inflows: ArrowUse[];
};

/**
 * A resource-first (candidate-seeded) evaluation plan. Each root is seeded
 * with concrete `(subject_kind, subject_id, resource_id)` rows; candidates
 * flow down arrows by primary key to the few parents those rows reference,
 * and each permission node is decided once per candidate. Every node appears
 * once however many roots, arrows, subject types, or batch items reach it, so
 * one statement shares all of its work.
 */
export class DemandPlan {
  readonly #context: DemandPlanContext;
  readonly #nodes = new Map<string, DemandNode>();
  readonly #order: DemandNode[] = [];
  #aliasCount = 0;
  #emitted = false;

  constructor(context: DemandPlanContext) {
    this.#context = context;
  }

  /** Registers seed rows for `entity#permission`; returns its proven-rows CTE, or null when impossible. */
  root(entity: string, permission: string, seed: string): string | null {
    if (!this.#context.possible.permission(entity, permission)) return null;
    const node = this.#permissionNode(entity, permission);
    node.seeds.push(seed);
    return node.ok;
  }

  /** Registers seed rows for an anonymous expression on `entity`. */
  rootExpression(entity: string, expression: CompiledPermissionExpression, seed: string): string | null {
    if (!this.#context.possible.expression(entity, expression)) return null;
    const key = `x:${entity}\u0000${canonicalExpressionKey(expression)}`;
    let node = this.#nodes.get(key);
    if (node === undefined) {
      node = this.#createNode(key, entity, expression, undefined, "");
    }
    node.seeds.push(seed);
    return node.ok;
  }

  /** True when some subject of the plan's types could satisfy `expression` on `entity`. */
  possible(entity: string, expression: CompiledPermissionExpression): boolean {
    return this.#context.possible.expression(entity, expression);
  }

  /** The plan's CTE definitions. Call once, after every root is registered. */
  ctes(): readonly string[] {
    if (this.#emitted) throw new Error("A demand plan emits its CTEs once");
    this.#emitted = true;
    this.#discover();
    const emitted = this.#components().map((component) => this.#emit(component));
    return [...emitted.flatMap((entry) => entry.needs), ...[...emitted].reverse().flatMap((entry) => entry.oks)];
  }

  #nextIndex(): string {
    const index = `${this.#context.aliasPrefix ?? ""}${String(this.#aliasCount)}`;
    this.#aliasCount += 1;
    return index;
  }

  #permissionNode(entity: string, permission: string): DemandNode {
    const key = permissionIdentity(entity, permission);
    const existing = this.#nodes.get(key);
    if (existing !== undefined) return existing;
    const scc = this.#context.cycles.sccFor(entity, permission);
    const definition = this.#context.model.permissions.find(
      (candidate) => candidate.entity === entity && candidate.wireName === permission,
    );
    if (definition === undefined) throw new Error(`Postgres policy cannot find permission ${permission}.`);
    return this.#createNode(key, entity, scc === undefined ? definition.expression : undefined, scc, permission);
  }

  #createNode(
    key: string,
    entity: string,
    expression: CompiledPermissionExpression | undefined,
    scc: RecursiveSccPlan | undefined,
    permission: string,
  ): DemandNode {
    const index = this.#nextIndex();
    const node: DemandNode = {
      key,
      entity,
      expression,
      scc,
      permission,
      need: `point_policy_need_${index}`,
      ok: `point_policy_ok_${index}`,
      seeds: [],
      inflows: [],
    };
    this.#nodes.set(key, node);
    this.#order.push(node);
    return node;
  }

  /** Walks every arrow a registered node can need, creating target nodes. */
  #discover(): void {
    const seen = new Set<string>();
    for (let index = 0; index < this.#order.length; index += 1) {
      const node = this.#order[index];
      if (node === undefined) continue;
      for (const use of this.#outsideArrows(node)) {
        // Repeated arrow occurrences feed the same parents; one hop suffices.
        const key = JSON.stringify([node.key, use.relation, use.target.entity, use.target.permission]);
        if (seen.has(key)) continue;
        seen.add(key);
        this.#permissionNode(use.target.entity, use.target.permission).inflows.push(use);
      }
      for (const edge of this.#internalEdges(node)) {
        this.#permissionNode(edge.toEntity, edge.toPermission);
      }
    }
  }

  /** Arrows leaving the node's component: its whole expression, or an SCC member's base and guards. */
  #outsideArrows(node: DemandNode): readonly ArrowUse[] {
    const uses: ArrowUse[] = [];
    const visit = (expression: CompiledPermissionExpression): void => {
      this.#collectArrows(node, expression, uses);
    };
    if (node.expression !== undefined) visit(node.expression);
    if (node.scc !== undefined) {
      const member = node.scc.nodes.find((candidate) => candidate.identity === node.key);
      if (member?.base !== undefined) visit(member.base);
      for (const edge of this.#internalEdges(node)) for (const guard of edge.guards) visit(guard);
    }
    return uses;
  }

  #collectArrows(node: DemandNode, expression: CompiledPermissionExpression, uses: ArrowUse[]): void {
    const { possible } = this.#context;
    if (!possible.expression(node.entity, expression)) return;
    switch (expression.kind) {
      case "relation":
        return;
      case "any-of":
      case "all-of":
        for (const child of expression.expressions) this.#collectArrows(node, child, uses);
        return;
      case "exclude":
        this.#collectArrows(node, expression.include, uses);
        this.#collectArrows(node, expression.exclude, uses);
        return;
      case "through":
      case "through-all":
        for (const target of possibleTargets(this.#context, node.entity, expression)) {
          uses.push({ from: node, relation: expression.relation, target });
        }
    }
  }

  /** SCC edges leaving `node` whose target and guards some subject could satisfy. */
  #internalEdges(node: DemandNode): RecursiveSccPlan["edges"] {
    const { possible } = this.#context;
    if (node.scc === undefined) return [];
    return node.scc.edges.filter(
      (edge) =>
        edge.fromEntity === node.entity &&
        edge.fromPermission === node.permission &&
        possible.permission(edge.toEntity, edge.toPermission) &&
        edge.guards.every((guard) => possible.expression(edge.fromEntity, guard)),
    );
  }

  /** Nodes grouped by SCC, ordered so every component follows all that flow into it. */
  #components(): readonly (readonly DemandNode[])[] {
    const byComponent = new Map<string, DemandNode[]>();
    for (const node of this.#order) {
      const key = node.scc?.id ?? node.key;
      const members = byComponent.get(key) ?? [];
      members.push(node);
      byComponent.set(key, members);
    }
    const ordered: DemandNode[][] = [];
    const placed = new Set<string>();
    const visiting = new Set<string>();
    const place = (key: string): void => {
      if (placed.has(key)) return;
      if (visiting.has(key)) throw new Error("Postgres SQL compilation does not support a cycle through permissions.");
      visiting.add(key);
      const members = byComponent.get(key) ?? [];
      for (const member of members) {
        for (const inflow of member.inflows) {
          const from = inflow.from.scc?.id ?? inflow.from.key;
          if (from !== key) place(from);
        }
      }
      visiting.delete(key);
      placed.add(key);
      ordered.push(members);
    };
    for (const key of byComponent.keys()) place(key);
    return ordered;
  }

  #predicateContext(): DemandPredicateContext {
    return {
      ...this.#context,
      okSource: (target) => {
        const node = this.#nodes.get(permissionIdentity(target.entity, target.permission));
        if (node === undefined) throw new Error("Demand plan reached an undiscovered permission");
        return node.ok;
      },
    };
  }

  /** Candidate rows flowing into `node`: its seeds plus parents of every inflowing arrow. */
  #candidateSelects(node: DemandNode): readonly string[] {
    const flows = node.inflows.flatMap((use) => {
      const alias = this.#context.builder.throughAlias();
      const edge = arrowEdge(this.#context, use.from.entity, use.relation, use.target, "source");
      if (edge === undefined) return [];
      return [
        `SELECT source.subject_kind, source.subject_id, ${edge.parentId(alias)} AS resource_id FROM ${use.from.need} source, ${edge.from(alias)} WHERE ${edge.where(alias)}`,
      ];
    });
    return [...node.seeds, ...flows];
  }

  #emit(component: readonly DemandNode[]): { readonly needs: readonly string[]; readonly oks: readonly string[] } {
    const [first] = component;
    if (first?.scc !== undefined) return compileDemandScc(this.#sccInput(first.scc, component));
    const context = this.#predicateContext();
    const needs = component.map((node) => {
      const selects = this.#candidateSelects(node);
      // UNION deduplicates; a lone select (e.g. repeated batch rows) needs DISTINCT.
      const body =
        selects.length === 0
          ? "SELECT ''::text, ''::text, ''::text WHERE false"
          : selects.length === 1
            ? `SELECT DISTINCT * FROM (${selects.join("")}) single_source`
            : selects.join(" UNION ");
      return `${node.need}(subject_kind, subject_id, resource_id) AS MATERIALIZED (${body})`;
    });
    const oks = component.map((node) => {
      if (node.expression === undefined) throw new Error("Demand plan node has no expression");
      const predicate = compileDemandPredicate(context, node.entity, node.expression, "candidate");
      return `${node.ok}(subject_kind, subject_id, resource_id) AS MATERIALIZED (SELECT candidate.subject_kind, candidate.subject_id, candidate.resource_id FROM ${node.need} candidate WHERE ${predicate})`;
    });
    return { needs, oks };
  }

  #sccInput(scc: RecursiveSccPlan, component: readonly DemandNode[]): Parameters<typeof compileDemandScc>[0] {
    return {
      ...this.#predicateContext(),
      scc,
      index: this.#nextIndex(),
      members: component.map((node): DemandSccMember => ({
        entity: node.entity,
        permission: node.permission,
        need: node.need,
        ok: node.ok,
        candidates: this.#candidateSelects(node),
        edges: this.#internalEdges(node),
      })),
    };
  }
}
