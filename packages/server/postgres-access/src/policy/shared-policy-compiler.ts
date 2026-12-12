import type {
  AuthorizationModelDefinition,
  CompiledArrowTarget,
  CompiledPermissionExpression,
} from "./policy-model.js";
import type { PermissionCyclePlan, RecursiveSccPlan } from "./permission-cycles.js";
import { compileRecursiveSharedBody } from "./compile-recursive-policy.js";
import { findColumnRelation } from "./column-relations.js";
import {
  canonicalExpressionKey,
  canSubjectReachRelation,
  flattenAssociative,
  type SubjectReachabilityMap,
} from "./expression-sharing.js";
import {
  buildColumnThroughAllSql,
  buildColumnThroughSql,
  buildThroughAllParentCheck,
  buildTupleThroughAllSql,
  buildTupleThroughSql,
} from "./shared-policy-through.js";
import type { PerRowOperands } from "./shared-policy-per-row.js";
import {
  isPolymorphicRelation,
  type LazySqlParam,
  permissionIdentity,
  type QueryBuilder,
  resolveArrowTargets,
} from "./policy-sql.js";

/**
 * Compiles a permission DAG into materialized CTEs with structural expression
 * sharing, literal parameter reuse, relation-set batching, and compile-time
 * subject-type branch pruning.
 */
export class SharedPolicyCompiler {
  readonly queries: string[] = [];
  /** `permissionIdentity(entity, relation)` keys read from `subject_reachable`. */
  readonly referencedRelations = new Set<string>();
  readonly #compiled = new Map<string, string | null>();
  readonly #permissions = new Map<string, string | null>();
  readonly #literals = new Map<string, string>();
  readonly #sccAliases = new Map<string, string | null>();
  readonly #sccNodeAliases = new Map<string, string | null>();
  readonly #active = new Set<string>();

  constructor(
    private readonly model: AuthorizationModelDefinition,
    private readonly cycles: PermissionCyclePlan,
    private readonly reachability: SubjectReachabilityMap,
    private readonly builder: QueryBuilder,
    private readonly namespace: LazySqlParam,
    private readonly subjectEntity: string | undefined,
    /** When given, `&` and `-` operands other than the generator are decided per generated row. */
    private readonly perRow?: PerRowOperands,
  ) {}

  literal(value: string): string {
    const existing = this.#literals.get(value);
    if (existing !== undefined) return existing;
    const placeholder = this.builder.value(value);
    this.#literals.set(value, placeholder);
    return placeholder;
  }

  /** The CTE holding every `(resource_kind, resource_id)` satisfying `expression` on `entity`. */
  expression(entity: string, expression: CompiledPermissionExpression): string | null {
    return this.#expression(entity, expression);
  }

  permission(entity: string, name: string): string | null {
    const identity = permissionIdentity(entity, name);
    const cached = this.#permissions.get(identity);
    if (cached !== undefined) return cached;
    const definition = this.model.permissions.find(
      (candidate) => candidate.entity === entity && candidate.wireName === name,
    );
    if (!definition) throw new Error(`Postgres policy cannot find permission ${name}.`);
    const scc = this.cycles.sccFor(entity, name);
    if (scc !== undefined) {
      const alias = this.#sccPermission(scc, entity, name);
      this.#permissions.set(identity, alias);
      return alias;
    }
    if (this.#active.has(identity)) {
      throw new Error("Postgres SQL compilation does not support a cycle through permissions.");
    }
    this.#active.add(identity);
    try {
      const alias = this.#expression(entity, definition.expression);
      this.#permissions.set(identity, alias);
      return alias;
    } finally {
      this.#active.delete(identity);
    }
  }

  #sccPermission(scc: RecursiveSccPlan, entity: string, name: string): string | null {
    const identity = permissionIdentity(entity, name);
    const existing = this.#sccNodeAliases.get(identity);
    if (existing !== undefined) return existing;
    const cteName = this.#compileScc(scc);
    if (cteName === null) {
      this.#sccNodeAliases.set(identity, null);
      return null;
    }
    const alias = this.#pushCte(
      `SELECT resource_kind, resource_id FROM ${cteName} WHERE resource_kind = ${this.literal(entity)} AND permission_name = ${this.literal(name)}`,
    );
    this.#sccNodeAliases.set(identity, alias);
    return alias;
  }

  #compileScc(scc: RecursiveSccPlan): string | null {
    const existing = this.#sccAliases.get(scc.id);
    if (existing !== undefined) return existing;
    const baseAliases = this.#collectSccBases(scc);
    if (baseAliases.size === 0) {
      this.#sccAliases.set(scc.id, null);
      return null;
    }
    const { edges, guardAliases } = this.#collectSccEdges(scc);
    const cteName = `rec_policy_${String(this.queries.length)}`;
    const body = compileRecursiveSharedBody({
      model: this.model,
      builder: this.builder,
      namespace: this.namespace,
      cteName,
      scc: { ...scc, edges },
      baseAliases,
      guardAliases,
    });
    this.queries.push(`${cteName}(resource_kind, resource_id, permission_name) AS (${body})`);
    this.#sccAliases.set(scc.id, cteName);
    return cteName;
  }

  #collectSccBases(scc: RecursiveSccPlan): Map<string, string> {
    const baseAliases = new Map<string, string>();
    for (const node of scc.nodes) {
      if (node.base === undefined) continue;
      const alias = this.#expression(node.entity, node.base);
      if (alias !== null) baseAliases.set(node.identity, alias);
    }
    return baseAliases;
  }

  #collectSccEdges(scc: RecursiveSccPlan): {
    readonly edges: RecursiveSccPlan["edges"];
    readonly guardAliases: Map<CompiledPermissionExpression, string>;
  } {
    const guardAliases = new Map<CompiledPermissionExpression, string>();
    const activeEdges = [];
    for (const edge of scc.edges) {
      if (this.#collectEdgeGuards(edge, guardAliases)) {
        activeEdges.push(edge);
      }
    }
    return { edges: activeEdges, guardAliases };
  }

  #collectEdgeGuards(
    edge: RecursiveSccPlan["edges"][number],
    guardAliases: Map<CompiledPermissionExpression, string>,
  ): boolean {
    for (const guard of edge.guards) {
      if (guardAliases.has(guard)) continue;
      const alias = this.#expression(edge.fromEntity, guard);
      if (alias === null) return false;
      guardAliases.set(guard, alias);
    }
    return true;
  }

  #expression(entity: string, expression: CompiledPermissionExpression): string | null {
    const cacheKey = `${entity}\u0000${canonicalExpressionKey(expression)}`;
    const cached = this.#compiled.get(cacheKey);
    if (cached !== undefined) return cached;
    const alias = this.#compileExpressionNode(entity, expression);
    this.#compiled.set(cacheKey, alias);
    return alias;
  }

  #compileExpressionNode(entity: string, expression: CompiledPermissionExpression): string | null {
    switch (expression.kind) {
      case "relation":
        return this.#relation(entity, expression.relation);
      case "through":
        return this.#through(entity, expression);
      case "through-all":
        return this.#throughAll(entity, expression);
      case "exclude":
        return this.#exclude(entity, expression.include, expression.exclude);
      case "any-of":
        return this.#anyOf(entity, expression.expressions);
      case "all-of":
        return this.#allOf(entity, expression.expressions);
    }
  }

  #pushCte(body: string): string {
    const alias = `point_policy_${String(this.queries.length)}`;
    this.queries.push(`${alias}(resource_kind, resource_id) AS MATERIALIZED (${body})`);
    return alias;
  }

  #relation(entity: string, relationName: string): string | null {
    if (!canSubjectReachRelation(this.reachability, entity, relationName, this.subjectEntity)) {
      return null;
    }
    this.referencedRelations.add(permissionIdentity(entity, relationName));
    const resourceKind = this.literal(entity);
    const relation = this.literal(relationName);
    return this.#pushCte(
      `SELECT resource_kind, resource_id FROM subject_reachable WHERE resource_kind = ${resourceKind} AND relation = ${relation}`,
    );
  }

  #exclude(
    entity: string,
    includeExpr: CompiledPermissionExpression,
    excludeExpr: CompiledPermissionExpression,
  ): string | null {
    const include = this.#expression(entity, includeExpr);
    if (include === null) return null;
    if (this.perRow !== undefined) {
      const body = this.perRow.excludeBody(entity, include, excludeExpr);
      return body === undefined ? include : this.#pushCte(body);
    }
    const exclude = this.#expression(entity, excludeExpr);
    if (exclude === null) return include;
    return this.#pushCte(`SELECT * FROM ${include} EXCEPT SELECT * FROM ${exclude}`);
  }

  #anyOf(entity: string, expressions: readonly CompiledPermissionExpression[]): string | null {
    const relations = new Set<string>();
    const children = new Set<string>();
    for (const child of flattenAssociative("any-of", expressions)) {
      if (child.kind === "relation") {
        if (canSubjectReachRelation(this.reachability, entity, child.relation, this.subjectEntity)) {
          relations.add(child.relation);
        }
        continue;
      }
      const alias = this.#expression(entity, child);
      if (alias !== null) children.add(alias);
    }
    const relationAlias = this.#relationSet(entity, [...relations].sort());
    if (relationAlias !== null) children.add(relationAlias);
    const unique = [...children];
    if (unique.length === 0) return null;
    if (unique.length === 1 && unique[0] !== undefined) return unique[0];
    return this.#pushCte(unique.map((child) => `SELECT * FROM ${child}`).join(" UNION "));
  }

  #relationSet(entity: string, relations: readonly string[]): string | null {
    if (relations.length === 0) return null;
    if (relations.length === 1 && relations[0] !== undefined) {
      return this.#relation(entity, relations[0]);
    }
    const cacheKey = `${entity}\u0000rs:${relations.join(",")}`;
    const cached = this.#compiled.get(cacheKey);
    if (cached !== undefined) return cached;
    for (const name of relations) this.referencedRelations.add(permissionIdentity(entity, name));
    const resourceKind = this.literal(entity);
    const placeholders = relations.map((name) => this.literal(name));
    const alias = this.#pushCte(
      `SELECT resource_kind, resource_id FROM subject_reachable WHERE resource_kind = ${resourceKind} AND relation IN (${placeholders.join(", ")})`,
    );
    this.#compiled.set(cacheKey, alias);
    return alias;
  }

  #allOf(entity: string, expressions: readonly CompiledPermissionExpression[]): string | null {
    if (this.perRow !== undefined) {
      const decided = this.perRow.allOf(entity, expressions, (generator) => this.#expression(entity, generator));
      if (decided === null) return null;
      return decided.body === undefined ? decided.generated : this.#pushCte(decided.body);
    }
    const children = new Set<string>();
    for (const child of flattenAssociative("all-of", expressions)) {
      const alias = this.#expression(entity, child);
      if (alias === null) return null;
      children.add(alias);
    }
    const unique = [...children];
    if (unique.length === 0) return null;
    if (unique.length === 1 && unique[0] !== undefined) return unique[0];
    return this.#pushCte(unique.map((child) => `SELECT * FROM ${child}`).join(" INTERSECT "));
  }

  #through(
    entity: string,
    expression: Extract<CompiledPermissionExpression, { readonly kind: "through" }>,
  ): string | null {
    const targets = resolveArrowTargets(this.model, entity, expression);
    const resolved = this.#resolveThroughTargets(targets);
    if (resolved.length === 0) return null;
    const cacheKey = `${entity}\u0000th:${expression.relation}:${resolved
      .map((entry) => `${entry.target.entity}=${entry.child}`)
      .sort()
      .join(",")}`;
    const cached = this.#compiled.get(cacheKey);
    if (cached !== undefined) return cached;
    const branches = resolved.map((entry) =>
      this.#throughBranch(entity, expression.relation, entry.target, entry.child),
    );
    const body =
      branches.length === 1 && branches[0] !== undefined
        ? branches[0]
        : branches.map((branch) => `(${branch})`).join(" UNION ");
    const alias = this.#pushCte(body);
    this.#compiled.set(cacheKey, alias);
    return alias;
  }

  #resolveThroughTargets(
    targets: readonly CompiledArrowTarget[],
  ): readonly { readonly target: CompiledArrowTarget; readonly child: string }[] {
    const resolved: { readonly target: CompiledArrowTarget; readonly child: string }[] = [];
    const seen = new Set<string>();
    for (const target of targets) {
      const child = this.permission(target.entity, target.permission);
      if (child === null) continue;
      const key = `${target.entity}\u0000${child}`;
      if (seen.has(key)) continue;
      seen.add(key);
      resolved.push({ target, child });
    }
    return resolved;
  }

  #throughBranch(entity: string, name: string, target: CompiledArrowTarget, child: string): string {
    const columnRel = findColumnRelation(this.model, entity, name);
    if (columnRel !== undefined) {
      return buildColumnThroughSql(columnRel, child, (value) => this.literal(value));
    }
    return buildTupleThroughSql({
      entity,
      child,
      relationName: name,
      target,
      namespace: this.namespace(),
      literal: (value) => this.literal(value),
    });
  }

  #throughAll(
    entity: string,
    expression: Extract<CompiledPermissionExpression, { readonly kind: "through-all" }>,
  ): string | null {
    const targets = resolveArrowTargets(this.model, entity, expression);
    const polymorphic = isPolymorphicRelation(this.model, entity, expression.relation);
    const columnRel = findColumnRelation(this.model, entity, expression.relation);
    if (columnRel !== undefined && targets[0] !== undefined) {
      const child = this.permission(targets[0].entity, targets[0].permission);
      if (child === null) return null;
      return this.#pushCte(buildColumnThroughAllSql(columnRel, child, (value) => this.literal(value)));
    }
    return this.#tupleThroughAll(entity, expression.relation, targets, polymorphic);
  }

  #tupleThroughAll(
    entity: string,
    name: string,
    targets: readonly CompiledArrowTarget[],
    polymorphic: boolean,
  ): string | null {
    const literal = (value: string): string => this.literal(value);
    const candidateBranches: string[] = [];
    const allowedParentChecks: string[] = [];
    for (const target of targets) {
      const child = this.permission(target.entity, target.permission);
      if (child !== null) {
        candidateBranches.push(
          buildTupleThroughSql({
            entity,
            child,
            relationName: name,
            target,
            namespace: this.namespace(),
            literal,
          }),
        );
      }
      allowedParentChecks.push(buildThroughAllParentCheck(target, child, polymorphic, literal));
    }
    if (candidateBranches.length === 0) return null;
    return this.#pushCte(
      buildTupleThroughAllSql({
        candidateBranches,
        allowedParentChecks,
        relationName: name,
        namespace: this.namespace(),
        literal,
      }),
    );
  }
}
