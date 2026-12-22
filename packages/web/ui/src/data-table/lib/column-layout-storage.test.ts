/**
 * What: a named table remembers the reader's column choice, dragged widths,
 * and pins, each under the host's own key prefix; unusable or failing storage reads as no choice and never throws.
 * Why: a reader who hid or resized columns expects them that way next visit,
 * and a blocked or corrupted store must never take the table down with it.
 */
import { describe, expect, it } from "vitest";

import {
  type ColumnLayoutScope,
  type ColumnLayoutStorage,
  columnLayoutStorageKey,
  readStoredColumnPinning,
  readStoredColumnSizing,
  readStoredColumnVisibility,
  writeStoredColumnPinning,
  writeStoredColumnSizing,
  writeStoredColumnVisibility,
} from "./column-layout-storage.js";

const ORDERS: ColumnLayoutScope = { storageKeyPrefix: "acme.data-table", tableId: "orders" };
const UNNAMED: ColumnLayoutScope = { storageKeyPrefix: "acme.data-table", tableId: undefined };
const VISIBILITY_KEY = "acme.data-table.orders.column-visibility";
const SIZING_KEY = "acme.data-table.orders.column-sizing";
const PINNING_KEY = "acme.data-table.orders.column-pinning";

function memoryStorage(): ColumnLayoutStorage & {
  readonly items: Map<string, string>;
} {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

const THROWING_STORAGE: ColumnLayoutStorage = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("column layout storage keys", () => {
  it("leads every key with the host's prefix, then the table's id", () => {
    expect(columnLayoutStorageKey("acme.data-table", "orders", "column-visibility")).toBe(VISIBILITY_KEY);
    expect(columnLayoutStorageKey("acme.data-table", "orders", "column-sizing")).toBe(SIZING_KEY);
    expect(columnLayoutStorageKey("acme.data-table", "orders", "column-pinning")).toBe(PINNING_KEY);
  });

  it("keeps two prefixes' choices for the same table id apart", () => {
    const storage = memoryStorage();
    writeStoredColumnVisibility(storage, ORDERS, { carrier: false });

    expect(readStoredColumnVisibility(storage, { ...ORDERS, storageKeyPrefix: "dads.data-table" })).toEqual({});
  });
});

describe("column visibility storage", () => {
  it("round-trips a named table's choice", () => {
    const storage = memoryStorage();
    writeStoredColumnVisibility(storage, ORDERS, { carrier: false });

    expect(storage.items.has(VISIBILITY_KEY)).toBe(true);
    expect(readStoredColumnVisibility(storage, ORDERS)).toEqual({
      carrier: false,
    });
  });

  it("keeps nothing for a table without an id", () => {
    const storage = memoryStorage();
    writeStoredColumnVisibility(storage, UNNAMED, { carrier: false });

    expect(storage.items.size).toBe(0);
    expect(readStoredColumnVisibility(storage, UNNAMED)).toEqual({});
  });

  it("reads malformed values as no choice", () => {
    const storage = memoryStorage();
    storage.setItem(VISIBILITY_KEY, "not json");
    expect(readStoredColumnVisibility(storage, ORDERS)).toEqual({});

    storage.setItem(VISIBILITY_KEY, JSON.stringify({ carrier: false, status: "no" }));
    expect(readStoredColumnVisibility(storage, ORDERS)).toEqual({
      carrier: false,
    });

    storage.setItem(VISIBILITY_KEY, "[false]");
    expect(readStoredColumnVisibility(storage, ORDERS)).toEqual({});
  });

  it("survives storage that throws", () => {
    expect(readStoredColumnVisibility(THROWING_STORAGE, ORDERS)).toEqual({});
    expect(() => {
      writeStoredColumnVisibility(THROWING_STORAGE, ORDERS, {});
    }).not.toThrow();
  });
});

describe("column sizing storage", () => {
  it("round-trips a named table's widths apart from its visibility", () => {
    const storage = memoryStorage();
    writeStoredColumnSizing(storage, ORDERS, { customer: 240 });

    expect(storage.items.has(SIZING_KEY)).toBe(true);
    expect(readStoredColumnSizing(storage, ORDERS)).toEqual({
      customer: 240,
    });
    expect(readStoredColumnVisibility(storage, ORDERS)).toEqual({});
  });

  it("keeps no widths for a table without an id", () => {
    const storage = memoryStorage();
    writeStoredColumnSizing(storage, UNNAMED, { customer: 240 });

    expect(storage.items.size).toBe(0);
    expect(readStoredColumnSizing(storage, UNNAMED)).toEqual({});
  });

  it("reads anything but positive finite widths as no width", () => {
    const storage = memoryStorage();
    storage.setItem(SIZING_KEY, "not json");
    expect(readStoredColumnSizing(storage, ORDERS)).toEqual({});

    storage.setItem(SIZING_KEY, JSON.stringify({ customer: 240, status: "wide", carrier: -5, ticket: 0 }));
    expect(readStoredColumnSizing(storage, ORDERS)).toEqual({
      customer: 240,
    });

    storage.setItem(SIZING_KEY, "[240]");
    expect(readStoredColumnSizing(storage, ORDERS)).toEqual({});
  });

  it("survives storage that throws", () => {
    expect(readStoredColumnSizing(THROWING_STORAGE, ORDERS)).toEqual({});
    expect(() => {
      writeStoredColumnSizing(THROWING_STORAGE, ORDERS, { customer: 240 });
    }).not.toThrow();
  });
});

describe("column pinning storage", () => {
  it("round-trips a named table's pins and forgets them when cleared", () => {
    const storage = memoryStorage();
    writeStoredColumnPinning(storage, ORDERS, { left: ["ticket"], right: ["actions"] });

    expect(storage.items.has(PINNING_KEY)).toBe(true);
    expect(readStoredColumnPinning(storage, ORDERS)).toEqual({ left: ["ticket"], right: ["actions"] });

    writeStoredColumnPinning(storage, ORDERS, null);
    expect(readStoredColumnPinning(storage, ORDERS)).toBeNull();
  });

  it("keeps no pins for a table without an id", () => {
    const storage = memoryStorage();
    writeStoredColumnPinning(storage, UNNAMED, { left: ["ticket"] });

    expect(storage.items.size).toBe(0);
    expect(readStoredColumnPinning(storage, UNNAMED)).toBeNull();
  });

  it("reads malformed values as no pins and drops ids that are not text", () => {
    const storage = memoryStorage();
    for (const malformed of ["not json", "[1]", "null", '"left"']) {
      storage.setItem(PINNING_KEY, malformed);
      expect(readStoredColumnPinning(storage, ORDERS)).toBeNull();
    }

    storage.setItem(PINNING_KEY, JSON.stringify({ left: ["ticket", 4], right: "actions" }));
    expect(readStoredColumnPinning(storage, ORDERS)).toEqual({ left: ["ticket"], right: [] });
  });

  it("survives storage that throws", () => {
    expect(readStoredColumnPinning(THROWING_STORAGE, ORDERS)).toBeNull();
    expect(() => {
      writeStoredColumnPinning(THROWING_STORAGE, ORDERS, null);
    }).not.toThrow();
  });
});
