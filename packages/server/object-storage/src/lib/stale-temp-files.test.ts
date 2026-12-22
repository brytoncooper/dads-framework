import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NODE_SWEEP_FILE_SYSTEM, removeStaleTempFiles } from "./stale-temp-files.js";

const CUTOFF = new Date("2026-11-16T12:00:00Z");
const BEFORE_CUTOFF = new Date(CUTOFF.getTime() - 60_000);
const AFTER_CUTOFF = new Date(CUTOFF.getTime() + 60_000);

let root: string;

async function file(path: string, written = BEFORE_CUTOFF): Promise<void> {
  const absolute = join(root, path);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, "{}");
  await utimes(absolute, written, written);
}

async function files(): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "stale-sweep-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("removeStaleTempFiles orphaned metadata", () => {
  it("removes old metadata and sidecars whose object is missing, counted apart from temp files", async () => {
    await file("object-metadata/a/gone.json");
    await file("object-metadata/a/gone.meta.json");
    await file("objects/a/gone.meta.json");
    // A folder of other keys is not the object.
    await file("object-metadata/folder.json");
    await file("objects/folder/child");
    await file("objects/a/half.tmp-1");

    await expect(removeStaleTempFiles(root, CUTOFF.getTime())).resolves.toEqual({
      removed: 1,
      orphansRemoved: 4,
      failed: 0,
      failedSample: null,
    });
    await expect(files()).resolves.toEqual(["objects/folder/child"]);
  });

  it("keeps metadata whose object exists, young orphans and files outside both folders", async () => {
    const kept = [
      "object-metadata/kept.json",
      "object-metadata/young.json",
      "objects/data.json",
      "objects/kept",
      "objects/kept.meta.json",
      "objects/young.meta.json",
      "settings.json",
    ];
    for (const path of kept) await file(path, path.includes("young") ? AFTER_CUTOFF : BEFORE_CUTOFF);

    await expect(removeStaleTempFiles(root, CUTOFF.getTime())).resolves.toMatchObject({ orphansRemoved: 0 });
    await expect(files()).resolves.toEqual(kept);
  });

  it("keeps metadata and counts a failure when the object cannot be checked", async () => {
    await file("object-metadata/locked.json");
    const locked = join(root, "objects", "locked");

    const sweep = await removeStaleTempFiles(root, CUTOFF.getTime(), {
      ...NODE_SWEEP_FILE_SYSTEM,
      stat: (path) =>
        path === locked
          ? Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" }))
          : NODE_SWEEP_FILE_SYSTEM.stat(path),
    });

    expect(sweep).toEqual({ removed: 0, orphansRemoved: 0, failed: 1, failedSample: "object-metadata/locked.json" });
    await expect(files()).resolves.toEqual(["object-metadata/locked.json"]);
  });
});
