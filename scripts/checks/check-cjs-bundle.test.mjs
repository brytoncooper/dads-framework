import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { bootFailure, bootTargets, runtimePackages, selectPackages } from "./check-cjs-bundle.mjs";

async function withTempDir(run) {
  const dir = mkdtempSync(join(tmpdir(), "check-cjs-bundle-"));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function entry(dir, source) {
  const path = join(dir, "entry.mjs");
  writeFileSync(path, source);
  return path;
}

test("passes an entry that boots as CommonJS, with an optional SDK only imported lazily", () =>
  withTempDir(async (dir) => {
    const lazy = `export async function load() { try { return await import("@aws-sdk/client-s3"); } catch { return null; } }`;

    assert.equal(await bootFailure(entry(dir, lazy)), null);
  }));

test("fails an entry that calls createRequire(import.meta.url) at the top level", () =>
  withTempDir(async (dir) => {
    const source = `import { createRequire } from "node:module"; export const load = createRequire(import.meta.url);`;

    assert.match(await bootFailure(entry(dir, source)), /ERR_INVALID_ARG_VALUE/);
  }));

test("fails an entry that needs an optional SDK to boot", () =>
  withTempDir(async (dir) => {
    const source = `import { S3Client } from "@aws-sdk/client-s3"; export const client = new S3Client({});`;

    assert.match(await bootFailure(entry(dir, source)), /Cannot find module '@aws-sdk\/client-s3'/);
  }));

test("fails an entry that cannot be bundled", () =>
  withTempDir(async (dir) => {
    assert.match(await bootFailure(entry(dir, `import "./missing.mjs";`)), /bundling failed/);
  }));

test("takes each JavaScript export as a target and leaves testing surfaces out", () => {
  const targets = bootTargets({
    name: "@scope/pkg",
    folder: "/pkg",
    exports: {
      ".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
      "./core": "./dist/core.js",
      "./testing": "./dist/testing.js",
      "./core/testing": "./dist/core/testing.js",
      "./styles.css": "./dist/styles.css",
    },
  });

  assert.deepEqual(targets, [
    { specifier: "@scope/pkg", file: join("/pkg", "dist/index.js") },
    { specifier: "@scope/pkg/core", file: join("/pkg", "dist/core.js") },
  ]);
});

test("checks built packages, and requires object storage or the named package to be built", () =>
  withTempDir((dir) => {
    const manifest = (folder, name, built) => {
      mkdirSync(join(dir, folder, built ? "dist" : "src"), { recursive: true });
      writeFileSync(join(dir, folder, "package.json"), JSON.stringify({ name }));
    };
    manifest("packages/core", "@dads-framework/core", true);
    manifest("packages/server/http", "@dads-framework/http", false);
    manifest("packages/server/object-storage", "@dads-framework/object-storage", false);
    const names = (requested) => selectPackages(runtimePackages(dir), requested);

    assert.match(names([]).problem, /object-storage is not built/);
    assert.match(names(["@dads-framework/http"]).problem, /not built/);
    assert.match(names(["@dads-framework/unknown"]).problem, /not a server, core, client or documents package/);
    assert.deepEqual(
      names(["@dads-framework/core"]).selected.map((selected) => selected.name),
      ["@dads-framework/core"],
    );
    manifest("packages/server/object-storage", "@dads-framework/object-storage", true);
    assert.deepEqual(
      names([]).selected.map((selected) => selected.name),
      ["@dads-framework/core", "@dads-framework/object-storage"],
    );
  }));
