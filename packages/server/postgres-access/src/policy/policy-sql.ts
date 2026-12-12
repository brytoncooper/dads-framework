import type {
  AuthorizationModelDefinition,
  CompiledArrowTarget,
  CompiledColumnRelation,
  CompiledPermissionExpression,
} from "./policy-model.js";
import type { PostgresValue } from "../postgres-types.js";
import { findColumnRelation } from "./column-relations.js";
import type { RelationPair, SubjectReachabilityScope } from "./subject-reachability-scope.js";
import { admissibleUsersetPredicate, bindUsersetEdges, type UsersetEdgePlaceholders } from "./userset-edges.js";

/** The single relationship table every compiled policy statement reads. */
export const TUPLES = "dad_authorization_relationship";

/** Stable map key for one `(entity, permission)` pair. */
export function permissionIdentity(entity: string, permission: string): string {
  return `${entity}\u0000${permission}`;
}

/** Split a `permissionIdentity` key back into `[entity, permission]`. */
export function splitIdentity(value: string): readonly [string, string] {
  const index = value.indexOf("\u0000");
  return [value.slice(0, index), value.slice(index + 1)];
}

/** True when a tuple has no expiration or expires strictly after transaction start. */
export function notExpired(alias: string): string {
  return `(${alias}.expires_at IS NULL OR ${alias}.expires_at > now())`;
}

/** Lazily allocates and caches a single `$N` placeholder when first referenced in SQL. */
export type LazySqlParam = () => string;

/**
 * Collects every literal a compiled statement needs as an ordinal parameter and
 * hands out the distinct table aliases a nested `through` traversal joins on.
 */
export class QueryBuilder {
  readonly values: PostgresValue[] = [];
  readonly #paramOffset: number;
  #throughAliasCount = 0;
  #cteAliasCount = 0;
  #hasRecursive = false;
  #usersetEdges: UsersetEdgePlaceholders | undefined;
  readonly #literals = new Map<string, string>();

  constructor(paramOffset = 1) {
    this.#paramOffset = paramOffset;
  }

  value(value: PostgresValue): string {
    const index = this.#paramOffset + this.values.length;
    this.values.push(value);
    return `$${String(index)}`;
  }

  /** One placeholder per distinct string literal in the statement. */
  literal(value: string): string {
    const existing = this.#literals.get(value);
    if (existing !== undefined) return existing;
    const placeholder = this.value(value);
    this.#literals.set(value, placeholder);
    return placeholder;
  }

  lazyValue(value: PostgresValue): LazySqlParam {
    let placeholder: string | undefined;
    return () => {
      placeholder ??= this.value(value);
      return placeholder;
    };
  }

  /** The placeholder index the next bound value receives. */
  get nextPlaceholder(): number {
    return this.#paramOffset + this.values.length;
  }

  /**
   * Appends the values of a sub-statement compiled on `new QueryBuilder(this.nextPlaceholder)`,
   * so a sub-statement that is compiled and then discarded never leaves an unbound placeholder.
   */
  absorb(child: QueryBuilder): void {
    if (child.#paramOffset !== this.nextPlaceholder) {
      throw new Error("QueryBuilder.absorb: child was not started at this builder's next placeholder");
    }
    this.values.push(...child.values);
    if (child.hasRecursive) this.markRecursive();
  }

  get throughCount(): number {
    return this.#throughAliasCount;
  }

  get hasRecursive(): boolean {
    return this.#hasRecursive;
  }

  markRecursive(): void {
    this.#hasRecursive = true;
  }

  /** The model's declared userset edges, bound once per statement. */
  usersetEdges(model: AuthorizationModelDefinition): UsersetEdgePlaceholders {
    this.#usersetEdges ??= bindUsersetEdges(model, (value) => this.value(value));
    return this.#usersetEdges;
  }

  throughAlias(): string {
    const alias = `through_tuple_${String(this.#throughAliasCount)}`;
    this.#throughAliasCount += 1;
    return alias;
  }

  cteAlias(prefix: string): string {
    const alias = `${prefix}_${String(this.#cteAliasCount)}`;
    this.#cteAliasCount += 1;
    return alias;
  }
}

type ArrowExpression = Extract<CompiledPermissionExpression, { readonly kind: "through" | "through-all" }>;

/** True when a relation declares more than one direct entity target type. */
export function isPolymorphicRelation(model: AuthorizationModelDefinition, entity: string, relation: string): boolean {
  const definition = model.relations.find(
    (candidate) => candidate.entity === entity && candidate.wireName === relation,
  );
  const entityTargets = definition?.targets.filter((target) => target.kind === "entity") ?? [];
  return entityTargets.length > 1;
}

/** Resolves all direct entity targets defining the permission for an arrow. */
export function resolveArrowTargets(
  model: AuthorizationModelDefinition,
  entity: string,
  expression: ArrowExpression,
): readonly CompiledArrowTarget[] {
  if (expression.targets !== undefined) {
    if (expression.targets.length === 0) {
      throw new Error(`Postgres policy is missing arrow targets for ${entity}.${expression.relation}.`);
    }
    return expression.targets;
  }
  const definition = model.relations.find(
    (candidate) => candidate.entity === entity && candidate.wireName === expression.relation,
  );
  const entityTargets = definition?.targets.filter((target) => target.kind === "entity") ?? [];
  const resolved = entityTargets
    .filter((target) =>
      model.permissions.some(
        (candidate) => candidate.entity === target.entity && candidate.wireName === expression.permission,
      ),
    )
    .map((target) => ({
      entity: target.entity,
      permission: expression.permission,
    }));
  if (resolved.length === 0) {
    throw new Error(
      `Postgres policy is missing a through permission for ${entity}.${expression.relation}->${expression.permission}.`,
    );
  }
  return resolved;
}

/** True when any relation in the model accepts a userset (`entity#relation`) subject. */
export function modelHasUsersetTargets(model: AuthorizationModelDefinition): boolean {
  return model.relations.some((relation) => relation.targets.some((target) => target.kind === "subject-set"));
}

/** Describes whether a specific `(entity, relation)` accepts userset or wildcard subjects. */
export function relationTargetCapabilities(
  model: AuthorizationModelDefinition,
  entity: string,
  relation: string,
): { readonly allowsUsersets: boolean; readonly allowsWildcards: boolean } {
  const definition = model.relations.find(
    (candidate) => candidate.entity === entity && candidate.wireName === relation,
  );
  // An undeclared relation admits no userset tuple (Lean `tupleAdmissible`).
  if (definition === undefined) {
    return { allowsUsersets: false, allowsWildcards: true };
  }
  return {
    allowsUsersets: definition.targets.some((target) => target.kind === "subject-set"),
    allowsWildcards: definition.targets.some((target) => target.kind === "wildcard"),
  };
}

/** The resource side of one compiled relation check. */
export type RelationCheckResource = {
  /**
   * Entity whose relation definition is consulted. Every caller pins `kind` to
   * it: a bound parameter, a checked input row, or a kind-guarded arrow hop.
   */
  readonly entity: string;
  /** SQL expression yielding the persisted resource kind. */
  readonly kind: string;
  /** SQL expression yielding the resource id. */
  readonly id: string;
};

/** Dispatches to column-backed FK lookup, direct PK lookup, or recursive userset membership. */
export function compiledRelationCheck(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  namespace: LazySqlParam,
  subjectKind: string,
  subjectId: string,
  resource: RelationCheckResource,
  relationName: string,
): string {
  const { entity: resourceEntity, kind: resourceKind, id: resourceId } = resource;
  const columnRel = findColumnRelation(model, resourceEntity, relationName);
  if (columnRel !== undefined) {
    const entitySql = builder.value(columnRel.entity);
    const targetKindSql = builder.value(columnRel.targetEntity);
    return `EXISTS (SELECT 1
      FROM ${columnRel.table} col_tuple
      WHERE (${resourceKind})::text = ${entitySql}::text
        AND (${subjectKind})::text = ${targetKindSql}::text
        AND col_tuple.${columnRel.idColumn}::text = (${resourceId})::text
        AND col_tuple.${columnRel.targetIdColumn}::text = (${subjectId})::text)`;
  }
  const namespaceSql = namespace();
  const relationSql = builder.value(relationName);
  const { allowsUsersets, allowsWildcards } = relationTargetCapabilities(model, resourceEntity, relationName);
  // `kind` is exactly `resourceEntity`, so per-(entity, relation) userset
  // analysis is exact even when other relations use subject-sets.
  if (!allowsUsersets) {
    return directRelationMembershipCheck(
      namespaceSql,
      subjectKind,
      subjectId,
      resourceKind,
      resourceId,
      relationSql,
      allowsWildcards,
    );
  }
  const edges = builder.usersetEdges(model);
  return relationMembershipCheck(namespaceSql, subjectKind, subjectId, resourceKind, resourceId, relationSql, edges);
}

/** Direct primary-key membership check when a relation has no userset targets. */
export function directRelationMembershipCheck(
  namespace: string,
  subjectKind: string,
  subjectId: string,
  resourceKind: string,
  resourceId: string,
  relationSql: string,
  allowsWildcards: boolean,
): string {
  const subjectCondition = allowsWildcards
    ? `((tuple.subject_id = ${subjectId} AND tuple.subject_is_wildcard = false) OR (tuple.subject_id = '' AND tuple.subject_is_wildcard = true))`
    : `tuple.subject_id = ${subjectId} AND tuple.subject_is_wildcard = false`;
  return `EXISTS (SELECT 1
    FROM ${TUPLES} tuple
    WHERE tuple.namespace = ${namespace}
      AND tuple.resource_kind = ${resourceKind}
      AND tuple.resource_id = ${resourceId}
      AND tuple.relation = ${relationSql}
      AND tuple.subject_kind = ${subjectKind}
      AND tuple.subject_relation = ''
      AND ${subjectCondition}
      AND ${notExpired("tuple")}
    OFFSET 0)`;
}

function columnRelationDirectBranches(
  columnRelations: readonly CompiledColumnRelation[] | undefined,
  builder: QueryBuilder | undefined,
  subjectKind: string,
  subjectId: string,
): string {
  if (columnRelations === undefined || columnRelations.length === 0 || builder === undefined) {
    return "";
  }
  return columnRelations
    .map((col) => {
      const entitySql = builder.value(col.entity);
      const relationSql = builder.value(col.relation);
      const targetKindSql = builder.value(col.targetEntity);
      return ` UNION ALL SELECT ${entitySql}::text, col_direct.${col.idColumn}::text, ${relationSql}::text
        FROM ${col.table} col_direct
        WHERE (${subjectKind})::text = ${targetKindSql}::text
          AND col_direct.${col.targetIdColumn}::text = (${subjectId})::text`;
    })
    .join("");
}

function directSubjectMatchCondition(
  subjectKind: string,
  subjectId: string,
  builder: QueryBuilder | undefined,
  scope: SubjectReachabilityScope | undefined,
): string {
  if (scope === undefined || builder === undefined) {
    return `((direct_tuple.subject_is_wildcard = false AND direct_tuple.subject_kind = ${subjectKind} AND direct_tuple.subject_id = ${subjectId}) OR (direct_tuple.subject_is_wildcard = true AND direct_tuple.subject_kind = ${subjectKind} AND direct_tuple.subject_id = ''))`;
  }
  const directRelParam = builder.value([...scope.directRelations]);
  const concrete = `(direct_tuple.subject_is_wildcard = false AND direct_tuple.subject_kind = ${subjectKind} AND direct_tuple.subject_id = ${subjectId} AND direct_tuple.relation = ANY(${directRelParam}::text[]))`;
  // One arm per wildcard resource kind, so each arm seeks the subject lookup
  // index on (namespace, subject_kind, '', resource_kind, relation) instead of
  // scanning every wildcard tuple of the subject kind across all entity types.
  const wildcards = relationPairArms("direct_tuple", scope.wildcardRelations, builder).map(
    (arm) =>
      `(direct_tuple.subject_is_wildcard = true AND direct_tuple.subject_kind = ${subjectKind} AND direct_tuple.subject_id = '' AND ${arm})`,
  );
  return `(${[concrete, ...wildcards].join(" OR ")})`;
}

/** `alias.resource_kind = $kind AND alias.relation = ANY($relations)`, one arm per distinct kind. */
function relationPairArms(alias: string, pairs: readonly RelationPair[], builder: QueryBuilder): readonly string[] {
  const byKind = new Map<string, string[]>();
  for (const pair of pairs) {
    const relations = byKind.get(pair.entity) ?? [];
    relations.push(pair.relation);
    byKind.set(pair.entity, relations);
  }
  return [...byKind].map(
    ([kind, relations]) =>
      `${alias}.resource_kind = ${builder.value(kind)} AND ${alias}.relation = ANY(${builder.value(relations)}::text[])`,
  );
}

/** Reach all non-expired direct and wildcard tuples for a subject (no userset recursion). */
export function directSubjectReachability(
  namespace: string,
  subjectKind: string,
  subjectId: string,
  columnRelations?: readonly CompiledColumnRelation[],
  builder?: QueryBuilder,
  scope?: SubjectReachabilityScope,
): string {
  const columnBranches = columnRelationDirectBranches(columnRelations, builder, subjectKind, subjectId);
  const directPredicate = directSubjectMatchCondition(subjectKind, subjectId, builder, scope);
  return `subject_reachable(resource_kind, resource_id, relation) AS (
      SELECT direct_tuple.resource_kind, direct_tuple.resource_id, direct_tuple.relation
      FROM ${TUPLES} direct_tuple
      WHERE direct_tuple.namespace = ${namespace}
        AND direct_tuple.subject_relation = ''
        AND ${notExpired("direct_tuple")}
        AND ${directPredicate}${columnBranches}
    )`;
}

/**
 * Reach all non-expired relationship usersets containing a concrete subject.
 * Only rows on a reachable userset `(resource_kind, relation)` recurse, and
 * only into admissible userset tuples (declared userset edges); a scope with
 * no reachable usersets needs no recursion at all.
 */
export function subjectReachability(
  namespace: string,
  subjectKind: string,
  subjectId: string,
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  scope: SubjectReachabilityScope,
): string {
  if (scope.usersetRelations.length === 0) {
    return directSubjectReachability(namespace, subjectKind, subjectId, model.columnRelations, builder, scope);
  }
  const columnBranches = columnRelationDirectBranches(model.columnRelations, builder, subjectKind, subjectId);
  const directPredicate = directSubjectMatchCondition(subjectKind, subjectId, builder, scope);
  const usersetArms = relationPairArms("child_relation", scope.usersetRelations, builder);
  const admissible = admissibleUsersetPredicate("tuple", builder.usersetEdges(model));
  return `subject_reachable(resource_kind, resource_id, relation) AS (
      SELECT direct_tuple.resource_kind, direct_tuple.resource_id, direct_tuple.relation
      FROM ${TUPLES} direct_tuple
      WHERE direct_tuple.namespace = ${namespace}
        AND direct_tuple.subject_relation = ''
        AND ${notExpired("direct_tuple")}
        AND ${directPredicate}${columnBranches}
      UNION
      SELECT parent.resource_kind, parent.resource_id, parent.relation
      FROM subject_reachable child_relation
      CROSS JOIN LATERAL (
        SELECT tuple.resource_kind, tuple.resource_id, tuple.relation
        FROM ${TUPLES} tuple
        WHERE tuple.namespace = ${namespace}
          AND tuple.subject_kind = child_relation.resource_kind
          AND tuple.subject_id = child_relation.resource_id
          AND tuple.subject_relation = child_relation.relation
          AND tuple.subject_is_wildcard = false
          AND tuple.subject_relation <> ''
          AND ${admissible}
          AND ${notExpired("tuple")}
        OFFSET 0
      ) parent
      WHERE ${usersetArms.map((arm) => `(${arm})`).join(" OR ")}
    )`;
}

/**
 * Checks direct, wildcard, or recursive userset membership on one relation.
 * UNION deduplicates usersets, including cycles and diamonds.
 */
export function relationMembershipCheck(
  namespace: string,
  subjectKind: string,
  subjectId: string,
  resourceKind: string,
  resourceId: string,
  relationSql: string,
  edges: UsersetEdgePlaceholders,
): string {
  return `EXISTS (WITH RECURSIVE requested(resource_kind, resource_id, relation) AS (
    VALUES (${resourceKind}, ${resourceId}, ${relationSql})
    UNION
    SELECT child.subject_kind, child.subject_id, child.subject_relation
    FROM requested requested_relation
    CROSS JOIN LATERAL (
      SELECT tuple.subject_kind, tuple.subject_id, tuple.subject_relation
      FROM ${TUPLES} tuple
      WHERE tuple.namespace = ${namespace}
        AND tuple.resource_kind = requested_relation.resource_kind
        AND tuple.resource_id = requested_relation.resource_id
        AND tuple.relation = requested_relation.relation
        AND tuple.subject_is_wildcard = false
        AND tuple.subject_relation <> ''
        AND ${admissibleUsersetPredicate("tuple", edges)}
        AND ${notExpired("tuple")}
      OFFSET 0
    ) child
  )
  SELECT 1
  FROM ${TUPLES} tuple
  JOIN requested requested_relation
    ON requested_relation.resource_kind = tuple.resource_kind
    AND requested_relation.resource_id = tuple.resource_id
    AND requested_relation.relation = tuple.relation
  WHERE tuple.namespace = ${namespace}
    AND ${notExpired("tuple")}
    AND ((tuple.subject_is_wildcard = false AND tuple.subject_relation = '' AND tuple.subject_kind = ${subjectKind} AND tuple.subject_id = ${subjectId}) OR (tuple.subject_is_wildcard = true AND tuple.subject_kind = ${subjectKind}))
  LIMIT 1)`;
}
