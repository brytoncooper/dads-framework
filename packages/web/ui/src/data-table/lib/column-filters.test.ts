import { describe, expect, it } from "vitest";

import { mergeColumnFilters, toColumnFilters, toUrlFilters } from "./column-filters.js";
import type { FilterOperator, FilterVariant } from "./data-table-types.js";
import { EMPTY_CHOICE_VALUE } from "./empty-choice.js";

type Organization = {
  name: string;
  status: string;
  tags: string[];
  createdAt: string;
};

const columnVariants = new Map<string, FilterVariant>([
  ["name", "text"],
  ["status", "select"],
  ["tags", "multiSelect"],
  ["createdAt", "date"],
]);

const allowlists = new Map<string, readonly FilterOperator[]>([
  ["name", ["ne", "eq"]],
  ["status", ["ne", "eq"]],
  ["tags", ["notInArray", "inArray"]],
  ["createdAt", ["gte", "isBetween"]],
]);

describe("toColumnFilters", () => {
  it("takes the variant from the column, never from the URL", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "status", value: "ACTIVE", variant: "text" }],
      columnVariants,
    );

    expect(filter?.variant).toBe("select");
  });

  it("falls back to the column's default operator when the URL omits one", () => {
    const [text] = toColumnFilters<Organization>([{ id: "name", value: "feeds" }], columnVariants);
    const [select] = toColumnFilters<Organization>([{ id: "status", value: "ACTIVE" }], columnVariants);

    expect(text?.operator).toBe("iLike");
    expect(select?.operator).toBe("eq");
  });

  it("keeps an operator the URL spelled out", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "createdAt", operator: "gte", value: "2026-01-01" }],
      columnVariants,
    );

    expect(filter?.operator).toBe("gte");
  });

  it("gives a chooser column its value as a list", () => {
    const [filter] = toColumnFilters<Organization>([{ id: "status", value: "ACTIVE" }], columnVariants);

    expect(filter?.value).toEqual(["ACTIVE"]);
  });

  it("gives a typed-into column its value as text", () => {
    const [filter] = toColumnFilters<Organization>([{ id: "name", value: ["feeds"] }], columnVariants);

    expect(filter?.value).toBe("feeds");
  });

  it("drops a filter on a column this table does not have", () => {
    expect(
      toColumnFilters<Organization>(
        [
          { id: "somethingElse", value: "x" },
          { id: "name", value: "feeds" },
        ],
        columnVariants,
      ).map((filter) => filter.id),
    ).toEqual(["name"]);
  });

  it("names each filter row the same way every render", () => {
    const filters = [
      { id: "name", value: "a" },
      { id: "name", operator: "ne" as const, value: "b" },
    ];

    const first = toColumnFilters<Organization>(filters, columnVariants);
    const second = toColumnFilters<Organization>(filters, columnVariants);

    expect(first.map((filter) => filter.filterId)).toEqual(second.map((filter) => filter.filterId));
    expect(new Set(first.map((filter) => filter.filterId)).size).toBe(2);
  });
});

describe("toColumnFilters with allowed operators", () => {
  it("gives a bare value the first allowed operator when the default is not allowed", () => {
    const [text] = toColumnFilters<Organization>([{ id: "name", value: "feeds" }], columnVariants, allowlists);
    const [date] = toColumnFilters<Organization>(
      [{ id: "createdAt", value: "2026-01-01" }],
      columnVariants,
      allowlists,
    );

    expect(text?.operator).toBe("ne");
    expect(date?.operator).toBe("gte");
  });

  it("keeps the variant's default when the column allows it", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "name", value: "feeds" }],
      columnVariants,
      new Map([["name", ["eq", "iLike"]]]),
    );

    expect(filter?.operator).toBe("iLike");
  });

  it("gives a bare list the list default when allowed, not the first allowed one", () => {
    const [select] = toColumnFilters<Organization>([{ id: "tags", value: ["a", "b"] }], columnVariants, allowlists);
    const [date] = toColumnFilters<Organization>(
      [{ id: "createdAt", value: ["2026-01-01", "2026-02-01"] }],
      columnVariants,
      allowlists,
    );

    expect(select?.operator).toBe("inArray");
    expect(date?.operator).toBe("isBetween");
  });

  it("gives a bare single value the first allowed operator, even a list one", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "tags", value: "a" }],
      columnVariants,
      new Map([["tags", ["notInArray"]]]),
    );

    expect(filter?.operator).toBe("notInArray");
  });

  it("never gives a single multiSelect value a valueless operator", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "tags", value: "a" }],
      columnVariants,
      new Map([["tags", ["inArray", "isEmpty"]]]),
    );

    expect(filter?.operator).toBe("inArray");
  });

  it("never gives a single multiSelect value a valueless operator listed first", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "tags", value: "a" }],
      columnVariants,
      new Map([["tags", ["isEmpty", "isNotEmpty", "notInArray"]]]),
    );

    expect(filter?.operator).toBe("notInArray");
  });

  it("never gives a list of multiSelect values a valueless operator", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "tags", value: ["a", "b"] }],
      columnVariants,
      new Map([["tags", ["isEmpty", "inArray"]]]),
    );

    expect(filter?.operator).toBe("inArray");
  });

  it("never gives a date value a valueless operator next to isBetween", () => {
    const [single] = toColumnFilters<Organization>(
      [{ id: "createdAt", value: "2026-01-01" }],
      columnVariants,
      new Map([["createdAt", ["isBetween", "isEmpty"]]]),
    );
    const [range] = toColumnFilters<Organization>(
      [{ id: "createdAt", value: ["2026-01-01", "2026-02-01"] }],
      columnVariants,
      new Map([["createdAt", ["isBetween", "isEmpty"]]]),
    );

    expect(single?.operator).toBe("isBetween");
    expect(range?.operator).toBe("isBetween");
  });

  it("never gives a number or range value a valueless operator", () => {
    const variants = new Map<string, FilterVariant>([
      ["loads", "number"],
      ["weight", "range"],
    ]);
    const operators = new Map<string, readonly FilterOperator[]>([
      ["loads", ["isEmpty", "isNotEmpty", "gt"]],
      ["weight", ["isBetween", "isEmpty"]],
    ]);

    const [number, range] = toColumnFilters<Organization>(
      [
        { id: "loads", value: "3" },
        { id: "weight", value: ["1", "5"] },
      ],
      variants,
      operators,
    );

    expect(number?.operator).toBe("gt");
    expect(range?.operator).toBe("isBetween");
  });

  it("keeps a valueless operator the column allows when it is the only one", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "tags", value: "a" }],
      columnVariants,
      new Map([["tags", ["isEmpty"]]]),
    );

    expect(filter?.operator).toBe("isEmpty");
  });

  it("keeps a valueless operator the URL spelled out", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "tags", operator: "isEmpty", value: "a" }],
      columnVariants,
      new Map([["tags", ["inArray", "isEmpty"]]]),
    );

    expect(filter?.operator).toBe("isEmpty");
  });

  it("keeps an operator the URL spelled out", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "name", operator: "eq", value: "feeds" }],
      columnVariants,
      allowlists,
    );

    expect(filter?.operator).toBe("eq");
  });

  it("leaves columns without an allowlist on the variant's default", () => {
    const [filter] = toColumnFilters<Organization>(
      [{ id: "name", value: "feeds" }],
      columnVariants,
      new Map([["status", ["ne"]]]),
    );

    expect(filter?.operator).toBe("iLike");
  });
});

describe("toUrlFilters with allowed operators", () => {
  it("writes the operator even when it is the one the column would assume", () => {
    expect(
      toUrlFilters<Organization>(
        [
          {
            id: "name",
            value: "feeds",
            variant: "text",
            operator: "ne",
            filterId: "name",
          },
        ],
        columnVariants,
        allowlists,
      ),
    ).toEqual([{ id: "name", operator: "ne", value: "feeds" }]);
  });

  it("keeps an operator the allowlist would not have assumed", () => {
    expect(
      toUrlFilters<Organization>(
        [
          {
            id: "name",
            value: "feeds",
            variant: "text",
            operator: "eq",
            filterId: "name",
          },
        ],
        columnVariants,
        allowlists,
      ),
    ).toEqual([{ id: "name", operator: "eq", value: "feeds" }]);
  });

  it("writes a list operator for a list and for a single value", () => {
    const [list] = toUrlFilters<Organization>(
      [
        {
          id: "tags",
          value: ["a", "b"],
          variant: "multiSelect",
          operator: "inArray",
          filterId: "tags",
        },
      ],
      columnVariants,
      allowlists,
    );
    const [single] = toUrlFilters<Organization>(
      [
        {
          id: "tags",
          value: ["a"],
          variant: "multiSelect",
          operator: "inArray",
          filterId: "tags",
        },
      ],
      columnVariants,
      allowlists,
    );

    expect(list).toEqual({
      id: "tags",
      operator: "inArray",
      value: ["a", "b"],
    });
    expect(single).toEqual({
      id: "tags",
      operator: "inArray",
      value: ["a"],
    });
  });

  it("never writes an operator the URL would read back differently", () => {
    const filters = toColumnFilters<Organization>([{ id: "tags", value: ["a", "b"] }], columnVariants, allowlists);

    const roundTripped = toColumnFilters<Organization>(
      toUrlFilters(filters, columnVariants, allowlists),
      columnVariants,
      allowlists,
    );

    expect(roundTripped.map((filter) => filter.operator)).toEqual(["inArray"]);
  });
});

describe("toUrlFilters", () => {
  it("drops the operator when it is the column's default", () => {
    expect(
      toUrlFilters<Organization>(
        [
          {
            id: "status",
            value: ["ACTIVE"],
            variant: "select",
            operator: "eq",
            filterId: "status",
          },
        ],
        columnVariants,
      ),
    ).toEqual([{ id: "status", value: ["ACTIVE"] }]);
  });

  it("keeps an operator the reader chose", () => {
    expect(
      toUrlFilters<Organization>(
        [
          {
            id: "createdAt",
            value: "2026-01-01",
            variant: "date",
            operator: "gte",
            filterId: "createdAt",
          },
        ],
        columnVariants,
      ),
    ).toEqual([{ id: "createdAt", operator: "gte", value: "2026-01-01" }]);
  });

  it("never writes the variant or the row name back to the URL", () => {
    const [filter] = toUrlFilters<Organization>(
      [
        {
          id: "name",
          value: "feeds",
          variant: "text",
          operator: "iLike",
          filterId: "abc123",
        },
      ],
      columnVariants,
    );

    expect(filter && Object.keys(filter).sort()).toEqual(["id", "value"]);
  });
});

describe("mergeColumnFilters", () => {
  it("gives a newly added multiSelect filter the filter menu's default operator", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "tags", value: ["a"] }],
      [],
      columnVariants,
      allowlists,
      new Set(),
    );

    expect(filter?.operator).toBe("inArray");
  });

  it("gives a newly added filter the first allowed operator when the variant default is not allowed", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "name", value: "feeds" }],
      [],
      columnVariants,
      allowlists,
      new Set(),
    );

    expect(filter?.operator).toBe("ne");
  });

  it("gives a newly added filter on a column with no allowlist the variant default", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "name", value: "feeds" }],
      [],
      columnVariants,
      new Map(),
      new Set(),
    );

    expect(filter?.operator).toBe("iLike");
  });

  it("gives a newly added date range on an allowlisted column isBetween", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "createdAt", value: ["1700000000000", "1700500000000"] }],
      [],
      columnVariants,
      allowlists,
      new Set(),
    );

    expect(filter?.operator).toBe("isBetween");
  });

  it("gives a newly added single date on an allowlisted column a single-value operator", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "createdAt", value: "1700000000000" }],
      [],
      columnVariants,
      allowlists,
      new Set(),
    );

    expect(filter?.operator).toBe("gte");
  });

  it("keeps the operator a filter already had", () => {
    const [previous] = toColumnFilters<Organization>(
      [{ id: "tags", operator: "notInArray", value: "a" }],
      columnVariants,
      allowlists,
    );
    if (previous === undefined) throw new Error("expected a previous filter");

    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "tags", value: ["a", "b"] }],
      [previous],
      columnVariants,
      allowlists,
      new Set(),
    );

    expect(filter?.operator).toBe("notInArray");
  });

  it("turns the empty choice of an empty-choice column into isEmpty", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "tags", value: [EMPTY_CHOICE_VALUE] }],
      [],
      columnVariants,
      allowlists,
      new Set(["tags"]),
    );

    expect(filter?.operator).toBe("isEmpty");
  });

  it("gives a value picked on an empty-choice column a value operator", () => {
    const [filter] = mergeColumnFilters<Organization>(
      [{ id: "tags", value: ["a"] }],
      [],
      columnVariants,
      new Map([["tags", ["inArray", "isEmpty"]]]),
      new Set(["tags"]),
    );

    expect(filter?.operator).toBe("inArray");
  });

  it("drops a column filter with no usable value", () => {
    expect(
      mergeColumnFilters<Organization>([{ id: "tags", value: undefined }], [], columnVariants, allowlists, new Set()),
    ).toEqual([]);
  });
});
