import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { entityIdSchema } from "../../entity-id.js";
import { filterField, filterSpec } from "../index.js";

/**
 * What: a field's `operators` allowlist only accepts operators that field's
 * kind supports, never an empty list, and a parsed clause keeps the value type
 * its field's schema produces.
 * Why: listing a date-only operator on a text field would silently refuse
 * every clause for it, and a clause that widened to `string` would lose the
 * brand that keeps one entity's id out of another's query.
 */
describe("filterField operators allowlist types", () => {
  it("accepts operators of the field's own kind", () => {
    expect(filterField.text({ operators: ["iLike", "isEmpty"] }).kind).toBe("text");
    expect(filterField.enum(z.enum(["A"]), { operators: ["inArray"] }).kind).toBe("enum");
    expect(filterField.date({ operators: ["isBetween", "lt"] }).kind).toBe("date");
  });

  it("refuses an operator from another kind and an empty list", () => {
    // @ts-expect-error `lt` is a number/date operator, not a text one
    const textWithDateOperator = filterField.text({ operators: ["lt"] });
    // @ts-expect-error `iLike` is a text operator, not a date one
    const dateWithTextOperator = filterField.date({ operators: ["iLike"] });
    // @ts-expect-error `inArray` is an enum/id operator, not a boolean one
    const booleanWithInArray = filterField.boolean({ operators: ["inArray"] });
    // @ts-expect-error an empty allowlist would refuse every clause
    const numberWithNoOperators = filterField.number({ operators: [] });

    expect(textWithDateOperator.kind).toBe("text");
    expect(dateWithTextOperator.kind).toBe("date");
    expect(booleanWithInArray.kind).toBe("boolean");
    expect(numberWithNoOperators.kind).toBe("number");
  });
});

describe("filterSpec clause types", () => {
  const ownerIdSchema = entityIdSchema("OwnerId", "An owner id");
  const spec = filterSpec({
    status: filterField.enum(z.enum(["OPEN", "CLOSED"])),
    ownerId: filterField.id(ownerIdSchema),
    quantity: filterField.number(),
  });
  type Clause = ReturnType<typeof spec.parse>[number];

  it("narrows a clause by field and operator to the value its schema produces", () => {
    expectTypeOf<Clause["field"]>().toEqualTypeOf<"status" | "ownerId" | "quantity">();
    expectTypeOf<Extract<Clause, { field: "status" }>["kind"]>().toEqualTypeOf<"enum">();

    for (const clause of spec.parse("status.OPEN,CLOSED*quantity.isBetween.1,2")) {
      if (clause.field === "status" && clause.operator === "inArray") {
        expectTypeOf(clause.value).toEqualTypeOf<readonly ("OPEN" | "CLOSED")[]>();
        expect(clause.value).toEqual(["OPEN", "CLOSED"]);
      }
      if (clause.field === "ownerId" && clause.operator === "inArray") {
        expectTypeOf(clause.value).toEqualTypeOf<readonly z.infer<typeof ownerIdSchema>[]>();
      }
      if (clause.field === "quantity" && clause.operator === "isBetween") {
        expectTypeOf(clause.value.from).toEqualTypeOf<number | undefined>();
        expect(clause.value).toEqual({ from: 1, to: 2 });
      }
    }
  });
});
