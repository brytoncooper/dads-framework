import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DadTestCliIo } from "../dad-test-cli.js";
import { inferZeroConfigManifest } from "../init/infer-zero-config-manifest.js";
import { defaultTestingManifestFileName, type TestingManifest } from "../testing-manifest.js";
import { loadTestingManifestForCommand } from "./load-manifest.js";

/**
 * Which manifest a CLI command runs against. A named `--manifest` and an
 * existing `dads.testing.json` are read from disk by the engine; only a
 * workspace with neither runs in zero-config mode, where the manifest `init`
 * would write is inferred in memory and sent to the engine inline.
 */
export type CommandManifest =
  | { readonly kind: "file"; readonly manifestPath?: string }
  | { readonly kind: "inferred"; readonly manifest: TestingManifest };

/**
 * Resolves the manifest for a command. An explicit `--manifest` is always
 * passed through as a path, so one that does not exist fails closed in the
 * engine: naming a file is a promise that file is the contract. In human mode a zero-config notice
 * goes to stderr; `--json` output stays exactly the versioned envelope.
 */
export function resolveCommandManifest(
  io: DadTestCliIo,
  manifestPath: string | undefined,
  json: boolean,
): CommandManifest {
  // The engine refuses a named manifest that does not exist; it is never
  // replaced by inference here.
  if (manifestPath !== undefined) return { kind: "file", manifestPath };
  if (existsSync(join(io.cwd, defaultTestingManifestFileName))) {
    return { kind: "file" };
  }
  const inferred = inferZeroConfigManifest(io.cwd);
  if (!json) {
    io.stderr(zeroConfigNotice(inferred.manifest));
  }
  return { kind: "inferred", manifest: inferred.manifest };
}

/** The request fields that point the engine at the resolved manifest. */
export function manifestRequestFields(source: CommandManifest): {
  readonly manifestPath?: string;
  readonly manifest?: TestingManifest;
} {
  if (source.kind === "inferred") return { manifest: source.manifest };
  return source.manifestPath === undefined ? {} : { manifestPath: source.manifestPath };
}

/** The manifest a command reads for explanation or reports, without inferring it twice. */
export async function readCommandManifest(io: DadTestCliIo, source: CommandManifest): Promise<TestingManifest> {
  if (source.kind === "inferred") return source.manifest;
  return loadTestingManifestForCommand(io, source.manifestPath);
}

function zeroConfigNotice(manifest: TestingManifest): string {
  const projects = manifest.projects.length;
  const tasks = manifest.tasks.length;
  return `dad-test: no ${defaultTestingManifestFileName} found; zero-config mode inferred ${String(projects)} project${projects === 1 ? "" : "s"} and ${String(tasks)} task${tasks === 1 ? "" : "s"} from package.json scripts (manifest: <inferred>). Run 'dad-test init' to persist ${defaultTestingManifestFileName} for overrides.\n`;
}
