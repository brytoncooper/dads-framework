import type { CheckManyIdentity } from "./compile-postgres-policy.js";
import { flattenAssociative } from "./expression-sharing.js";
import { analyzePermissionCycles } from "./permission-cycles.js";
import { permissionPossibility } from "./permission-possibility.js";
import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "./policy-model.js";
import {
  notExpired,
  permissionIdentity,
  type QueryBuilder,
  relationTargetCapabilities,
  resolveArrowTargets,
  splitIdentity,
  TUPLES,
} from "./policy-sql.js";
import { admissibleUsersetPredicate } from "./userset-edges.js";

type Node = { id: number; height: number; test: string };
type Hop = { from: number; relation: string; kind: string; to: number };

/**
 * Large acyclic batches share a single tuple walk. Node numbers identify
 * permissions, hop numbers identify arrow operands. Only these compiler-owned
 * integers enter SQL text. Names and request data remain parameters.
 */
export function compactBatch(
  model: AuthorizationModelDefinition,
  namespace: string,
  identities: readonly CheckManyIdentity[],
  input: string,
  builder: QueryBuilder,
  mode: "point" | "batch",
): string | undefined {
  if (model.columnRelations?.length) return undefined;
  const graph = buildGraph(model, identities, builder, mode);
  if (graph === undefined) return undefined;
  const { nodes, hops, roots, relations, wildcard } = graph;
  const ns = builder.value(namespace);
  const edges = `unnest(${builder.value(hops.map((h) => h.from))}::int[],${builder.value(hops.map((h) => h.relation))}::text[],${builder.value(hops.map((h) => h.kind))}::text[],${builder.value(hops.map((h) => h.to))}::int[]) WITH ORDINALITY`;
  const seed = `unnest(${builder.value(roots.map((r) => r.kind))}::text[],${builder.value(roots.map((r) => r.name))}::text[],${builder.value(roots.map((r) => r.node))}::int[])`;
  const match = `t.namespace=${ns} AND t.resource_kind=n.k AND t.resource_id=n.r AND t.relation=e.rel
    AND t.subject_kind=e.target AND t.subject_relation='' AND NOT t.subject_is_wildcard AND ${notExpired("t")}`;
  const levels = provenLevels(nodes);
  // s,u = subject kind/id, k,r = resource kind/id, p = permission, v = node.
  // A node fixes the resource kind, including for polymorphic arrows.
  return `WITH RECURSIVE input(ordinal,s,u,k,r,p) AS (${input}),
    roots(k,p,v) AS MATERIALIZED (SELECT * FROM ${seed}),
    edges(src,rel,target,dst,hop) AS MATERIALIZED (SELECT * FROM ${edges}),
    need(s,u,k,r,v) AS (
      SELECT s,u,k,r,v FROM input JOIN roots USING(k,p)
      UNION
      SELECT n.s,n.u,e.target,t.subject_id,e.dst FROM need n JOIN edges e ON e.src=n.v
      JOIN ${TUPLES} t ON ${match}),
    links AS MATERIALIZED (
      SELECT n.*,e.hop::int,e.dst,t.subject_id parent FROM need n JOIN edges e ON e.src=n.v
      JOIN ${TUPLES} t ON ${match}),
    grants AS MATERIALIZED (
      SELECT c.*, ${roleArray(model, builder, ns, relations, wildcard)} roles
      FROM (SELECT DISTINCT s,u,k,r FROM need) c),
    facts AS MATERIALIZED (SELECT n.*,roles FROM need n JOIN grants USING(s,u,k,r)),
    ${levels.join(",\n")}
    SELECT i.ordinal, h.v IS NOT NULL AS allowed FROM input i JOIN roots USING(k,p)
    LEFT JOIN linear_hits_${String(levels.length - 1)} h USING(s,u,k,r,v) ORDER BY i.ordinal`;
}

function buildGraph(
  model: AuthorizationModelDefinition,
  identities: readonly CheckManyIdentity[],
  builder: QueryBuilder,
  mode: "point" | "batch",
) {
  const possible = permissionPossibility(
    model,
    identities.flatMap((i) => i.subjectTypes),
  );
  const cycles = analyzePermissionCycles(model);
  const nodes = new Map<string, Node>();
  const hops: Hop[] = [];
  const relations = new Set<string>();
  const wildcard = new Map<string, { entity: string; relation: string }>();
  const shape = { supported: true, widestUnion: 0 };

  function visit(entity: string, permission: string): Node {
    const key = permissionIdentity(entity, permission);
    const prior = nodes.get(key);
    if (prior !== undefined) return prior;
    const node = { id: nodes.size, height: 0, test: "false" };
    nodes.set(key, node);
    if (!possible.permission(entity, permission)) return node;
    if (cycles.sccFor(entity, permission) !== undefined) {
      shape.supported = false;
      return node;
    }
    const definition = model.permissions.find((p) => p.entity === entity && p.wireName === permission);
    if (definition === undefined) throw new Error("Missing permission in compact batch");
    node.test = predicate(node, entity, definition.expression);
    return node;
  }

  function predicate(node: Node, entity: string, expression: CompiledPermissionExpression): string {
    if (!possible.expression(entity, expression)) return "false";
    switch (expression.kind) {
      case "relation":
        return membership(entity, [expression.relation]);
      case "any-of":
        return union(node, entity, expression.expressions);
      case "all-of":
        return expression.expressions.length === 0
          ? "true"
          : "(" + expression.expressions.map((child) => predicate(node, entity, child)).join(" AND ") + ")";
      case "exclude":
        return `(${predicate(node, entity, expression.include)} AND NOT ${predicate(node, entity, expression.exclude)})`;
      case "through-all":
        shape.supported = false;
        return "false";
      case "through":
        return arrow(node, entity, expression);
    }
  }

  function arrow(
    node: Node,
    entity: string,
    expression: Extract<CompiledPermissionExpression, { kind: "through" }>,
  ): string {
    const ids = [];
    for (const target of resolveArrowTargets(model, entity, expression)) {
      if (!possible.permission(target.entity, target.permission)) continue;
      const child = visit(target.entity, target.permission);
      node.height = Math.max(node.height, child.height + 1);
      const id = hops.push({ from: node.id, relation: expression.relation, kind: target.entity, to: child.id });
      ids.push(id);
    }
    return `(arrows && ARRAY[${ids.join(",")}])`;
  }

  function union(node: Node, entity: string, expressions: readonly CompiledPermissionExpression[]): string {
    const names = new Set<string>();
    const terms: string[] = [];
    for (const child of flattenAssociative("any-of", expressions)) {
      if (!possible.expression(entity, child)) continue;
      if (child.kind === "relation") names.add(child.relation);
      else terms.push(predicate(node, entity, child));
    }
    shape.widestUnion = Math.max(shape.widestUnion, names.size);
    if (names.size > 0) terms.push(membership(entity, [...names]));
    return `(${terms.join(" OR ")})`;
  }

  function membership(entity: string, names: string[]): string {
    for (const name of names) {
      relations.add(name);
      const caps = relationTargetCapabilities(model, entity, name);
      if (caps.allowsUsersets || caps.allowsWildcards)
        wildcard.set(permissionIdentity(entity, name), { entity, relation: name });
    }
    return `(roles && ${builder.value(names)}::text[])`;
  }

  const roots = identities.map(({ identity }) => {
    const [kind, name] = splitIdentity(identity);
    return { kind, name, node: visit(kind, name).id };
  });
  if (!shape.supported || relations.size === 0) return undefined;
  // Point checks only amortize the extra joins for wide relation unions.
  // Leave deep, narrow diamonds on their existing per-node plan.
  if (mode === "point" && shape.widestUnion < 8) return undefined;
  return { nodes: [...nodes.values()], hops, roots, relations, wildcard: [...wildcard.values()] };
}

/** Preserve the original relation while following only declared userset edges. */
function roleArray(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  ns: string,
  relations: Set<string>,
  wildcard: readonly { entity: string; relation: string }[],
): string {
  const admissible = admissibleUsersetPredicate("t", builder.usersetEdges(model));
  const names = builder.value([...relations]);
  const wild = `unnest(${builder.value(wildcard.map((w) => w.entity))}::text[],${builder.value(wildcard.map((w) => w.relation))}::text[])`;
  return `ARRAY(WITH RECURSIVE walk(origin,k,r,rel) AS (
    SELECT t.relation,t.subject_kind,t.subject_id,t.subject_relation FROM ${TUPLES} t
    WHERE t.namespace=${ns} AND t.resource_kind=c.k AND t.resource_id=c.r AND t.relation=ANY(${names}::text[])
      AND NOT t.subject_is_wildcard AND t.subject_relation<>'' AND ${admissible} AND ${notExpired("t")}
    UNION
    SELECT w.origin,t.subject_kind,t.subject_id,t.subject_relation FROM walk w JOIN ${TUPLES} t
      ON t.namespace=${ns} AND t.resource_kind=w.k AND t.resource_id=w.r AND t.relation=w.rel
    WHERE NOT t.subject_is_wildcard AND t.subject_relation<>'' AND ${admissible} AND ${notExpired("t")})
    SELECT t.relation FROM ${TUPLES} t
    WHERE t.namespace=${ns} AND t.resource_kind=c.k AND t.resource_id=c.r AND t.relation=ANY(${names}::text[])
      AND t.subject_kind=c.s AND t.subject_relation='' AND ${notExpired("t")}
      AND ((NOT t.subject_is_wildcard AND t.subject_id=c.u) OR
        (t.subject_is_wildcard AND t.subject_id='' AND (c.k,t.relation) IN (SELECT * FROM ${wild})))
    UNION ALL
    SELECT w.origin FROM walk w JOIN ${TUPLES} t
      ON t.namespace=${ns} AND t.resource_kind=w.k AND t.resource_id=w.r AND t.relation=w.rel
    WHERE t.subject_kind=c.s AND ${notExpired("t")} AND
      (t.subject_is_wildcard OR (t.subject_relation='' AND t.subject_id=c.u)))`;
}

/** Evaluate each permission once, after every permission its arrows depend on. */
function provenLevels(nodes: readonly Node[]): string[] {
  const levels: string[] = [];
  const maxHeight = nodes.reduce((max, node) => Math.max(max, node.height), 0);
  for (let height = 0; height <= maxHeight; height++) {
    const previous = "linear_hits_" + String(height - 1);
    const tests = nodes.filter((n) => n.height === height).map((n) => `WHEN ${String(n.id)} THEN ${n.test}`);
    const inputs =
      height === 0
        ? "facts"
        : `(SELECT f.*,coalesce(a.hits,'{}'::int[]) arrows FROM facts f LEFT JOIN (
      SELECT l.s,l.u,l.k,l.r,l.v,array_agg(l.hop) hits FROM links l JOIN ${previous} h
      ON h.s=l.s AND h.u=l.u AND h.v=l.dst AND h.r=l.parent GROUP BY l.s,l.u,l.k,l.r,l.v
    ) a USING(s,u,k,r,v)) ready`;
    levels.push(`linear_hits_${String(height)} AS MATERIALIZED (
      ${height === 0 ? "" : `SELECT * FROM ${previous} UNION ALL`}
      SELECT s,u,k,r,v FROM ${inputs} WHERE CASE v ${tests.join(" ")} ELSE false END)`);
  }
  return levels;
}
