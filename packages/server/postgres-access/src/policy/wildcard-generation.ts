import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "./policy-model.js";
import { resolveArrowTargets } from "./policy-sql.js";

/**
 * True when the expression's reverse (actor-first) set can be produced by a
 * wildcard tuple, so it may hold for every resource of a kind. Such an operand
 * must never generate the rows of an `&` or `-`: the plan would enumerate the
 * namespace. It is decided per candidate row instead.
 */
export function generatesFromWildcard(
  model: AuthorizationModelDefinition,
  entity: string,
  expression: CompiledPermissionExpression,
  visiting: ReadonlySet<string> = new Set(),
): boolean {
  switch (expression.kind) {
    case "relation":
      return (
        model.relations
          .find((relation) => relation.entity === entity && relation.wireName === expression.relation)
          ?.targets.some((target) => target.kind === "wildcard") ?? false
      );
    case "any-of":
      return expression.expressions.some((child) => generatesFromWildcard(model, entity, child, visiting));
    case "all-of":
      return expression.expressions.every((child) => generatesFromWildcard(model, entity, child, visiting));
    case "exclude":
      return generatesFromWildcard(model, entity, expression.include, visiting);
    case "through":
    case "through-all":
      return resolveArrowTargets(model, entity, expression).some((target) => {
        const key = `${target.entity}\u0000${target.permission}`;
        if (visiting.has(key)) return false;
        const definition = model.permissions.find(
          (permission) => permission.entity === target.entity && permission.wireName === target.permission,
        );
        return (
          definition !== undefined &&
          generatesFromWildcard(model, target.entity, definition.expression, new Set([...visiting, key]))
        );
      });
  }
}

/** Orders `&` operands so the first can generate candidates without a wildcard, when any can. */
export function generatorFirst(
  model: AuthorizationModelDefinition,
  entity: string,
  operands: readonly CompiledPermissionExpression[],
): readonly CompiledPermissionExpression[] {
  const index = operands.findIndex((operand) => !generatesFromWildcard(model, entity, operand));
  if (index <= 0) return operands;
  return [operands[index], ...operands.slice(0, index), ...operands.slice(index + 1)].filter(
    (operand): operand is CompiledPermissionExpression => operand !== undefined,
  );
}
