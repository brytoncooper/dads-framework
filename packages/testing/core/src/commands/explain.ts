import type { OptionSpecification } from "../cli-arguments.js";
import { writeCommandSuccess } from "../cli-output.js";
import type { DadTestCliIo, DadTestCommand } from "../dad-test-cli.js";
import { explainPlan, renderPlanExplanation } from "../explain-plan.js";
import type { TestingTaskCacheKey } from "../cache-key-types.js";
import { planTesting, planTestingWithCacheKeys } from "../testing-api.js";
import type { TestingOperationRequest, TestingPlanResult } from "../testing-api.js";
import { renderCacheKeys } from "./cache-key-report.js";
import { buildFocusedTaskExplanation, renderFocusedTaskExplanation } from "./explain-causal.js";
import { readCommandManifest } from "./command-manifest.js";
import { buildResolvedOperationRequest } from "./plan-run.js";

/**
 * `explain` selects the same scope as `plan`, so it accepts the same options
 * minus `--jobs`: explaining a plan runs nothing and has no worker limit.
 * `--why <taskId>` computes the real diff plan without forcing `--task` and
 * focuses output on one task's 3-line causal chain and 1-line fix.
 * `--explain-cache-key` adds what each runnable task's receipt key is hashed from.
 */
const explainOptions: readonly OptionSpecification[] = [
  { name: "--manifest", kind: "value" },
  { name: "--base", kind: "value" },
  { name: "--head", kind: "value" },
  { name: "--all", kind: "flag" },
  { name: "--only", kind: "flag" },
  { name: "--task", kind: "repeatable" },
  { name: "--why", kind: "value" },
  { name: "--explain-cache-key", kind: "flag" },
];

/**
 * `dad-test explain` reports the evidence behind a plan. The manifest is read
 * here rather than inside the explanation so an unreadable manifest fails the
 * command with its own message instead of quietly producing a thinner report.
 */
export const explainCommand: DadTestCommand = {
  options: explainOptions,
  execute: async (parsed, io, json) => {
    const whyTaskId = parsed.values.get("--why");
    if (whyTaskId !== undefined && (parsed.repeated.get("--task")?.length ?? 0) > 0) {
      throw new Error("--why cannot be combined with --task; pass --why alone to inspect the real diff decision.");
    }
    const { request: baseRequest, source } = buildResolvedOperationRequest(parsed, io, json);
    const request = whyTaskId === undefined ? baseRequest : { ...baseRequest, taskIds: [] };
    const { plan, cacheKeys } = await planForExplanation(request, parsed.flags.has("--explain-cache-key"));
    const manifest = await readCommandManifest(io, source);
    const explanation = explainPlan(plan, manifest);
    if (whyTaskId !== undefined) {
      const focused = buildFocusedTaskExplanation(explanation, whyTaskId, manifest);
      const focusedKeys = cacheKeys?.filter((task) => task.taskId === whyTaskId);
      writeExplanation(io, json, focused, renderFocusedTaskExplanation(focused), focusedKeys);
      return 0;
    }
    writeExplanation(io, json, explanation, renderPlanExplanation(explanation), cacheKeys);
    return 0;
  },
};

async function planForExplanation(
  request: TestingOperationRequest,
  withCacheKeys: boolean,
): Promise<{ readonly plan: TestingPlanResult; readonly cacheKeys?: readonly TestingTaskCacheKey[] }> {
  return withCacheKeys ? planTestingWithCacheKeys(request) : { plan: await planTesting(request) };
}

/**
 * The rendered explanation is the whole human output: a "completed" preamble
 * above a report the reader is meant to read is noise.
 */
function writeExplanation(
  io: DadTestCliIo,
  json: boolean,
  explanation: object,
  rendered: string,
  cacheKeys: readonly TestingTaskCacheKey[] | undefined,
): void {
  if (json) {
    writeCommandSuccess(io, json, "explain", cacheKeys === undefined ? explanation : { ...explanation, cacheKeys });
    return;
  }
  io.stdout(cacheKeys === undefined ? rendered : `${rendered}\n${renderCacheKeys(cacheKeys)}`);
}
