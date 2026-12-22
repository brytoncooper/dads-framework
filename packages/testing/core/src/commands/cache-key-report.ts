import type { TestingCacheKeyComponent, TestingTaskCacheKey } from "../cache-key-types.js";
import { plural } from "./diagnose.js";

const shortDigestLength = 12;

/** Renders each task's receipt key with one line per component; `--json` carries every entry. */
export function renderCacheKeys(cacheKeys: readonly TestingTaskCacheKey[]): string {
  const lines = ["Receipt keys:"];
  if (cacheKeys.length === 0) lines.push("  none: no task in this plan runs");
  for (const task of cacheKeys) {
    lines.push(`  ${task.taskId}: ${task.key ?? "not cacheable, so it always runs"}`);
    const components: readonly (readonly [string, TestingCacheKeyComponent])[] = Object.entries(task.breakdown ?? {});
    for (const [name, component] of components) {
      const count = plural(component.entries.length, "entry", "entries");
      lines.push(
        `    ${name.padEnd("lockfilePackages".length)}  ${component.digest.slice(0, shortDigestLength)}  ${count}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
