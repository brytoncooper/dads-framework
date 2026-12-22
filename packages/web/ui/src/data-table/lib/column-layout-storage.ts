import type { ColumnPinningState, ColumnSizingState, VisibilityState } from "@tanstack/react-table";

/** The slice of `Storage` the column layout needs, so tests pass a plain object. */
export type ColumnLayoutStorage = Pick<Storage, "getItem" | "setItem">;

/** The parts of a table's layout a reader can change, each remembered on its own. */
export type ColumnLayoutPart = "column-visibility" | "column-sizing" | "column-pinning";

/** Whose layout is meant: the host's key prefix, then the table's own id. */
export type ColumnLayoutScope = {
  readonly storageKeyPrefix: string;
  /** Absent for a table that keeps its layout for this visit only. */
  readonly tableId: string | undefined;
};

/**
 * Where one part of a table's layout is remembered. Every key a data table
 * writes is built here, so the host's prefix always leads it.
 */
export function columnLayoutStorageKey(storageKeyPrefix: string, tableId: string, part: ColumnLayoutPart): string {
  return [storageKeyPrefix, tableId, part].join(".");
}

/**
 * The column visibility a reader chose for this table last time, or an empty
 * state when nothing usable is stored. Storage that throws (private mode,
 * blocked site data) or holds anything but `{ [columnId]: boolean }` reads as
 * nothing chosen, never as an error.
 */
export function readStoredColumnVisibility(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
): VisibilityState {
  return parseColumnVisibility(readStoredPart(storage, scope, "column-visibility"));
}

/**
 * Remember the reader's column visibility for this table. A table without an
 * id keeps the choice for this visit only; a storage failure is ignored,
 * because losing a preference must never break the table.
 */
export function writeStoredColumnVisibility(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
  visibility: VisibilityState,
): void {
  writeStoredPart(storage, scope, "column-visibility", JSON.stringify(visibility));
}

/**
 * The column widths a reader dragged for this table last time, or none when
 * nothing usable is stored. Like visibility, storage that throws or holds
 * anything but `{ [columnId]: positive number }` reads as nothing chosen.
 */
export function readStoredColumnSizing(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
): ColumnSizingState {
  return parseColumnSizing(readStoredPart(storage, scope, "column-sizing"));
}

/** Remember the reader's column widths for this table, as visibility is. */
export function writeStoredColumnSizing(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
  sizing: ColumnSizingState,
): void {
  writeStoredPart(storage, scope, "column-sizing", JSON.stringify(sizing));
}

/**
 * The column pins a reader chose for this table last time, or null when
 * nothing usable is stored (so the table uses its default pinning).
 */
export function readStoredColumnPinning(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
): ColumnPinningState | null {
  return parseColumnPinning(readStoredPart(storage, scope, "column-pinning"));
}

/** Remember the reader's column pins for this table, or clear them when null. */
export function writeStoredColumnPinning(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
  pinning: ColumnPinningState | null,
): void {
  writeStoredPart(storage, scope, "column-pinning", pinning === null ? "" : JSON.stringify(pinning));
}

/** The browser's `localStorage`, or null where reading it throws or it is absent. */
export function readBrowserStorage(): ColumnLayoutStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The stored value as parsed JSON, or undefined when there is nothing usable. */
function readStoredPart(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
  part: ColumnLayoutPart,
): unknown {
  if (storage === null || scope.tableId === undefined) return undefined;
  try {
    const raw = storage.getItem(columnLayoutStorageKey(scope.storageKeyPrefix, scope.tableId, part));
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeStoredPart(
  storage: ColumnLayoutStorage | null,
  scope: ColumnLayoutScope,
  part: ColumnLayoutPart,
  text: string,
): void {
  if (storage === null || scope.tableId === undefined) return;
  try {
    storage.setItem(columnLayoutStorageKey(scope.storageKeyPrefix, scope.tableId, part), text);
  } catch {
    return;
  }
}

function readPlainEntries(value: unknown): [string, unknown][] | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.entries(value);
}

function parseColumnPinning(value: unknown): ColumnPinningState | null {
  const entries = readPlainEntries(value);
  if (entries === null) return null;
  const sides = new Map(entries);
  return { left: readColumnIds(sides.get("left")), right: readColumnIds(sides.get("right")) };
}

function readColumnIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function parseColumnVisibility(value: unknown): VisibilityState {
  const entries = readPlainEntries(value) ?? [];
  return Object.fromEntries(entries.filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
}

function parseColumnSizing(value: unknown): ColumnSizingState {
  const entries = readPlainEntries(value) ?? [];
  return Object.fromEntries(entries.filter(isStoredWidth));
}

function isStoredWidth(entry: [string, unknown]): entry is [string, number] {
  return typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0;
}
