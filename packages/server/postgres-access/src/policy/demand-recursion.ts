import type { CompiledArrowTarget } from "./policy-model.js";
import { arrowEdge, compileDemandPredicate, type DemandPredicateContext } from "./demand-predicate.js";
import type { RecursiveSccPlan } from "./permission-cycles.js";

/** One member permission of a recursive SCC inside a demand plan. */
export type DemandSccMember = {
  readonly entity: string;
  readonly permission: string;
  /** Projection CTE of this member's candidates. */
  readonly need: string;
  /** Projection CTE of this member's proven candidates. */
  readonly ok: string;
  /** `(subject_kind, subject_id, resource_id)` selects flowing in from outside the SCC. */
  readonly candidates: readonly string[];
  /** Live SCC edges leaving this member. */
  readonly edges: RecursiveSccPlan["edges"];
};

type DemandSccInput = DemandPredicateContext & {
  readonly scc: RecursiveSccPlan;
  readonly index: string;
  readonly members: readonly DemandSccMember[];
};

const COLUMNS = "subject_kind, subject_id, resource_kind, resource_id, permission_name";

/**
 * A monotonic permission cycle evaluated on demand. Candidates close over the
 * cycle's edges top-down from the rows that entered it; the least fixed point
 * then grows bottom-up from base cases, only over those candidates. UNION
 * deduplicates both recursions, so cyclic data terminates.
 */
export function compileDemandScc(input: DemandSccInput): {
  readonly needs: readonly string[];
  readonly oks: readonly string[];
} {
  input.builder.markRecursive();
  const need = `point_policy_need_scc_${input.index}`;
  const ok = `point_policy_ok_scc_${input.index}`;
  const project = (cte: string, member: DemandSccMember, alias: string) =>
    `${alias}(subject_kind, subject_id, resource_id) AS (SELECT subject_kind, subject_id, resource_id FROM ${cte} WHERE resource_kind = ${input.literal(member.entity)} AND permission_name = ${input.literal(member.permission)})`;
  return {
    needs: [compileNeed(input, need), ...input.members.map((member) => project(need, member, member.need))],
    oks: [compileOk(input, need, ok), ...input.members.map((member) => project(ok, member, member.ok))],
  };
}

function recursiveStep(cte: string, alias: string, edges: readonly string[]): string {
  if (edges.length === 0) return "";
  return ` UNION SELECT next_row.subject_kind, next_row.subject_id, next_row.resource_kind, next_row.resource_id, next_row.permission_name FROM ${cte} ${alias} CROSS JOIN LATERAL (${edges.join(" UNION ALL ")} OFFSET 0) next_row`;
}

function compileNeed(input: DemandSccInput, need: string): string {
  const anchors = input.members.flatMap((member) =>
    member.candidates.map(
      (select) =>
        `SELECT entering.subject_kind, entering.subject_id, ${input.literal(member.entity)}::text, entering.resource_id, ${input.literal(member.permission)}::text FROM (${select}) entering`,
    ),
  );
  const anchor =
    anchors.length === 0
      ? "SELECT ''::text, ''::text, ''::text, ''::text, ''::text WHERE false"
      : anchors.join(" UNION ");
  const steps = input.members.flatMap((member) =>
    member.edges.flatMap((edge) => {
      const target: CompiledArrowTarget = { entity: edge.toEntity, permission: edge.toPermission };
      const hop = arrowEdge(input, edge.fromEntity, edge.relation, target, "current_row");
      if (hop === undefined) return [];
      const alias = input.builder.throughAlias();
      return [
        `SELECT current_row.subject_kind, current_row.subject_id, ${input.literal(edge.toEntity)}::text AS resource_kind, ${hop.parentId(alias)} AS resource_id, ${input.literal(edge.toPermission)}::text AS permission_name FROM ${hop.from(alias)} WHERE current_row.resource_kind = ${input.literal(edge.fromEntity)} AND current_row.permission_name = ${input.literal(edge.fromPermission)} AND ${hop.where(alias)}`,
      ];
    }),
  );
  return `${need}(${COLUMNS}) AS (${anchor}${recursiveStep(need, "current_row", steps)})`;
}

function compileOk(input: DemandSccInput, need: string, ok: string): string {
  const bases = okBases(input);
  const anchor =
    bases.length === 0
      ? "SELECT ''::text, ''::text, ''::text, ''::text, ''::text WHERE false"
      : `SELECT ${prefixed("candidate")} FROM ${need} candidate WHERE ${bases.join(" OR ")}`;
  const steps = input.members.flatMap((member) => member.edges.flatMap((edge) => okStep(input, need, edge)));
  return `${ok}(${COLUMNS}) AS (${anchor}${recursiveStep(ok, "proven", steps)})`;
}

/** Members' non-recursive cases, each tagged with the member it proves. */
function okBases(input: DemandSccInput): readonly string[] {
  return input.members.flatMap((member) => {
    const base = input.scc.nodes.find(
      (node) => node.entity === member.entity && node.permission === member.permission,
    )?.base;
    if (base === undefined || !input.possible.expression(member.entity, base)) return [];
    return [
      `(candidate.resource_kind = ${input.literal(member.entity)} AND candidate.permission_name = ${input.literal(member.permission)} AND ${compileDemandPredicate(input, member.entity, base, "candidate")})`,
    ];
  });
}

/** A candidate holds when the parent its edge reaches was proven, under the edge's guards. */
function okStep(input: DemandSccInput, need: string, edge: RecursiveSccPlan["edges"][number]): readonly string[] {
  const target: CompiledArrowTarget = { entity: edge.toEntity, permission: edge.toPermission };
  const hop = arrowEdge(input, edge.fromEntity, edge.relation, target, "candidate");
  if (hop === undefined) return [];
  const alias = input.builder.throughAlias();
  const guards = edge.guards
    .map((guard) => ` AND ${compileDemandPredicate(input, edge.fromEntity, guard, "candidate")}`)
    .join("");
  return [
    `SELECT ${prefixed("candidate")} FROM ${need} candidate, ${hop.from(alias)} WHERE proven.resource_kind = ${input.literal(edge.toEntity)} AND proven.permission_name = ${input.literal(edge.toPermission)} AND candidate.subject_kind = proven.subject_kind AND candidate.subject_id = proven.subject_id AND candidate.resource_kind = ${input.literal(edge.fromEntity)} AND candidate.permission_name = ${input.literal(edge.fromPermission)} AND ${hop.where(alias)} AND ${hop.parentId(alias)} = proven.resource_id${guards}`,
  ];
}

function prefixed(alias: string): string {
  return COLUMNS.split(", ")
    .map((column) => `${alias}.${column}`)
    .join(", ");
}
