import type { AuthorizationModelDefinition } from "./policy-model.js";

/** One declared userset target: `resourceKind#relation` accepts `subjectKind#subjectRelation`. */
type UsersetEdge = {
  readonly resourceKind: string;
  readonly relation: string;
  readonly subjectKind: string;
  readonly subjectRelation: string;
};

/** The four parallel `text[]` columns of every declared userset edge, bound as array parameters. */
export type UsersetEdgeColumns = readonly [
  resourceKinds: readonly string[],
  relations: readonly string[],
  subjectKinds: readonly string[],
  subjectRelations: readonly string[],
];

const edgeCache = new WeakMap<AuthorizationModelDefinition, UsersetEdgeColumns>();

/**
 * Every `(resource_kind, relation, subject_kind, subject_relation)` the model
 * declares as a userset target. A stored userset tuple is admissible only when
 * it is one of these edges (Lean `tupleAdmissible`): usersets on a relation
 * with no userset targets, or naming an undeclared subject pair, never grant.
 */
export function declaredUsersetEdges(model: AuthorizationModelDefinition): UsersetEdgeColumns {
  const cached = edgeCache.get(model);
  if (cached !== undefined) return cached;
  const edges: UsersetEdge[] = [];
  for (const relation of model.relations) {
    for (const target of relation.targets) {
      if (target.kind !== "subject-set") continue;
      edges.push({
        resourceKind: relation.entity,
        relation: relation.wireName,
        subjectKind: target.entity,
        subjectRelation: target.relation,
      });
    }
  }
  const columns: UsersetEdgeColumns = [
    edges.map((edge) => edge.resourceKind),
    edges.map((edge) => edge.relation),
    edges.map((edge) => edge.subjectKind),
    edges.map((edge) => edge.subjectRelation),
  ];
  edgeCache.set(model, columns);
  return columns;
}

/** Placeholders already bound to the four `UsersetEdgeColumns` arrays, in order. */
export type UsersetEdgePlaceholders = readonly [string, string, string, string];

/** SQL predicate: the userset tuple under `alias` is a declared userset edge. */
export function admissibleUsersetPredicate(alias: string, placeholders: UsersetEdgePlaceholders): string {
  const [kinds, relations, subjectKinds, subjectRelations] = placeholders;
  return `(${alias}.resource_kind, ${alias}.relation, ${alias}.subject_kind, ${alias}.subject_relation) IN (SELECT * FROM unnest(${kinds}::text[], ${relations}::text[], ${subjectKinds}::text[], ${subjectRelations}::text[]))`;
}

/** Binds the model's declared userset edges as four array parameters. */
export function bindUsersetEdges(
  model: AuthorizationModelDefinition,
  bind: (value: readonly string[]) => string,
): UsersetEdgePlaceholders {
  const [kinds, relations, subjectKinds, subjectRelations] = declaredUsersetEdges(model);
  return [bind(kinds), bind(relations), bind(subjectKinds), bind(subjectRelations)];
}
