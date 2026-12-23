// Copies the non-TypeScript files a package's source refers to (stylesheets,
// images, declaration augmentations, plain `.mjs` scripts) from `src/` to
// `dist/`, keeping their relative paths, so the emitted JavaScript finds them.
// `tsc` emits only JavaScript and declarations. Also copies `pdfjs-dist`'s
// ES-module worker alongside `pdfjs-document.js` for `@dads-framework/ui` so
// Vite 8 / Rolldown and Node load it via a standard relative
// `new URL(..., import.meta.url)`.
//
// Usage: node scripts/build/copy-source-assets.mjs [packageDirectory...]
// With no arguments it copies for the package in the working directory.
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";

const ASSET = /\.(?:css|svg|png|mjs|d\.ts)$/;
const PDFJS_DOCUMENT_REL = join("overlays", "components", "attachment-viewer", "pdf", "pdfjs-document.ts");
const PDFJS_WORKER_OUT_REL = join("overlays", "components", "attachment-viewer", "pdf", "pdf.worker.min.mjs");

function copyAssets(sourceRoot, outputRoot, directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) {
      copyAssets(sourceRoot, outputRoot, path);
      continue;
    }
    if (!ASSET.test(entry)) continue;
    const target = join(outputRoot, relative(sourceRoot, path));
    mkdirSync(dirname(target), { recursive: true });
    cpSync(path, target);
  }
}

function copyVendorAssets(packageRoot, sourceRoot, outputRoot) {
  if (!existsSync(join(sourceRoot, PDFJS_DOCUMENT_REL))) return;
  const requireFromPackage = createRequire(join(packageRoot, "package.json"));
  const workerSource = requireFromPackage.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
  const target = join(outputRoot, PDFJS_WORKER_OUT_REL);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(workerSource, target);
}

const packageDirectories = process.argv.length > 2 ? process.argv.slice(2) : ["."];
for (const directory of packageDirectories) {
  const packageRoot = resolve(directory);
  const sourceRoot = join(packageRoot, "src");
  const outputRoot = join(packageRoot, "dist");
  copyAssets(sourceRoot, outputRoot, sourceRoot);
  copyVendorAssets(packageRoot, sourceRoot, outputRoot);
}
