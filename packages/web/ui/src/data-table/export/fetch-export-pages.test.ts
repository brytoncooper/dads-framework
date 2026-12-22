import { describe, expect, it, vi } from "vitest";

import { type DataTableExportPage, fetchExportPages } from "./fetch-export-pages.js";

/** A list of `total` numbered rows served `perPage` at a time. */
function listOf(total: number) {
  return vi.fn((page: number, perPage: number): Promise<DataTableExportPage<number>> => {
    const start = (page - 1) * perPage;
    const items = Array.from(
      { length: Math.max(0, Math.min(perPage, total - start)) },
      (_, index) => start + index + 1,
    );
    return Promise.resolve({ items, meta: { total } });
  });
}

describe("fetchExportPages", () => {
  it("pages from 1 in order until it holds every row", async () => {
    const fetchPage = listOf(250);

    const result = await fetchExportPages(fetchPage, { perPage: 100 });

    expect(fetchPage.mock.calls).toEqual([
      [1, 100],
      [2, 100],
      [3, 100],
    ]);
    expect(result.rows).toHaveLength(250);
    expect(result.rows[0]).toBe(1);
    expect(result.rows[249]).toBe(250);
    expect(result).toMatchObject({ total: 250, truncated: false });
  });

  it("stops at the total without asking for an empty page", async () => {
    const fetchPage = listOf(200);

    await fetchExportPages(fetchPage, { perPage: 100 });

    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("keeps the first maxRows rows and reports the cut", async () => {
    const fetchPage = listOf(1_000);

    const result = await fetchExportPages(fetchPage, {
      perPage: 100,
      maxRows: 250,
    });

    expect(fetchPage).toHaveBeenCalledTimes(3);
    expect(result.rows).toHaveLength(250);
    expect(result.rows[249]).toBe(250);
    expect(result).toMatchObject({ total: 1_000, truncated: true });
  });

  it("does not report a cut when the list fits exactly", async () => {
    const result = await fetchExportPages(listOf(200), {
      perPage: 100,
      maxRows: 200,
    });

    expect(result).toMatchObject({ total: 200, truncated: false });
  });

  it("returns no rows for an empty list after one request", async () => {
    const fetchPage = listOf(0);

    const result = await fetchExportPages(fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(1, 100);
    expect(result).toEqual({ rows: [], total: 0, truncated: false });
  });

  it("stops at an empty page when the list shrinks while paging", async () => {
    const fetchPage = vi.fn((page: number): Promise<DataTableExportPage<number>> =>
      Promise.resolve(page === 1 ? { items: [1, 2], meta: { total: 5 } } : { items: [], meta: { total: 2 } }),
    );

    const result = await fetchExportPages(fetchPage, { perPage: 2 });

    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ rows: [1, 2], total: 2, truncated: false });
  });
});
