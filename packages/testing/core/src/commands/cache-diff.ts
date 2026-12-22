import type {
  TestingCacheDiffComponent,
  TestingCacheDiffEntry,
  TestingCacheDiffResult,
  TestingCacheDiffSide,
} from "../cache-key-types.js";
import type { OptionSpecification, ParsedArguments } from "../cli-arguments.js";
import { writeCommandSuccess } from "../cli-output.js";
import type { DadTestCommand } from "../dad-test-cli.js";
import { cacheDiffTesting } from "../testing-api.js";
import { manifestRequestFields, resolveCommandManifest } from "./command-manifest.js";
import { plural } from "./diagnose.js";

const cacheDiffOptions: readonly OptionSpecification[] = [
  { name: "--manifest", kind: "value" },
  { name: "--task", kind: "value" },
  { name: "--base", kind: "value" },
  { name: "--head", kind: "value" },
];

const shortDigestLength = 12;

/**
 * `dad-test cache-diff` names what changed one task's receipt key between two
 * commits. A difference is the answer, not a failure, so it exits 0.
 */
export const cacheDiffCommand: DadTestCommand = {
  options: cacheDiffOptions,
  execute: async (parsed, io, json) => {
    const taskId = requireOption(parsed, "--task", "<id>");
    const base = requireOption(parsed, "--base", "<sha>");
    const head = parsed.values.get("--head");
    const source = resolveCommandManifest(io, parsed.values.get("--manifest"), json);
    const result = await cacheDiffTesting({
      workspaceRoot: io.cwd,
      ...manifestRequestFields(source),
      taskId,
      base,
      ...(head === undefined ? {} : { head }),
      ...(io.nativeBinary === undefined ? {} : { nativeBinary: io.nativeBinary }),
    });
    if (json) {
      writeCommandSuccess(io, json, "cache-diff", result);
    } else {
      io.stdout(renderCacheDiff(result));
    }
    return 0;
  },
};

function requireOption(parsed: ParsedArguments, name: string, placeholder: string): string {
  const value = parsed.values.get(name);
  if (value === undefined) throw new Error(`cache-diff requires ${name} ${placeholder}.`);
  return value;
}

/** Renders each differing component with the entries that account for it. */
export function renderCacheDiff(result: TestingCacheDiffResult): string {
  const lines = [
    `cache-diff ${result.taskId}: ${describeSide(result.base)} -> ${describeSide(result.head)}`,
    `  key: ${shortDigest(result.base.key)} -> ${shortDigest(result.head.key)}`,
    "",
    summarize(result),
  ];
  for (const component of result.components) {
    lines.push("", ...renderComponent(component));
  }
  const notes = result.notes ?? [];
  if (notes.length > 0) lines.push("", ...notes.map((note) => `note: ${note}`));
  return `${lines.join("\n")}\n`;
}

function describeSide(side: TestingCacheDiffSide): string {
  if (side.commit === undefined) return "working tree";
  const commit = shortDigest(side.commit);
  return side.reference === undefined || side.commit.startsWith(side.reference)
    ? commit
    : `${side.reference} (${commit})`;
}

function summarize(result: TestingCacheDiffResult): string {
  if (result.identical) return "The receipt keys are identical: a pass at one is reused at the other.";
  if (!result.base.cacheable || !result.head.cacheable) return "The receipt keys cannot be compared.";
  return `The receipt keys differ in ${plural(result.components.length, "component")}:`;
}

function renderComponent(component: TestingCacheDiffComponent): readonly string[] {
  return [
    `${component.component}  ${shortDigest(component.baseDigest)} -> ${shortDigest(component.headDigest)}`,
    ...component.entries.map(renderEntry),
  ];
}

function renderEntry(entry: TestingCacheDiffEntry): string {
  const label = `  ${entry.change.padEnd("reordered".length)}  ${entry.name}`;
  if (entry.change === "reordered") return label;
  if (entry.baseValue === entry.headValue) {
    return entry.change === "changed"
      ? `${label}  ${shortDigest(entry.baseDigest)} -> ${shortDigest(entry.headDigest)}`
      : label;
  }
  return `${label}  ${entry.baseValue ?? "(none)"} -> ${entry.headValue ?? "(none)"}`;
}

function shortDigest(digest: string | undefined): string {
  return digest === undefined ? "(none)" : digest.slice(0, shortDigestLength);
}
