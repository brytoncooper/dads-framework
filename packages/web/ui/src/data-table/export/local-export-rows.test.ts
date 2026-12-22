import { describe, expect, it } from "vitest";

import { localExportRows } from "./local-export-rows.js";

describe("localExportRows", () => {
  it("returns every row untruncated under the cap", async () => {
    const result = await localExportRows(["a", "b", "c"]);

    expect(result).toEqual({ rows: ["a", "b", "c"], truncated: false });
  });

  it("keeps all rows when exactly at the cap", async () => {
    const result = await localExportRows(["a", "b"], { maxRows: 2 });

    expect(result).toEqual({ rows: ["a", "b"], truncated: false });
  });

  it("caps at maxRows and reports truncation", async () => {
    const result = await localExportRows(["a", "b", "c"], { maxRows: 2 });

    expect(result).toEqual({ rows: ["a", "b"], truncated: true });
  });
});
