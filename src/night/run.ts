/** Runs the hunt, then proves and fixes its top suspects, each as its own saved task. */

import { join, resolve } from "node:path";
import type { OmegaDurableTaskJournalStore, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { finishedResults } from "../pipeline/attempts.ts";
import type { Sleep } from "../pipeline/fake-steps.ts";
import { runPipeline } from "../pipeline/run.ts";
import { testFileName } from "../prove/check.ts";
import { proofTargets } from "../prove/suspects.ts";
import type { ProofTarget } from "../prove/types.ts";
import type { Logger } from "../utils/log.ts";
import { afterFix, afterProof, type SuspectResult } from "./results.ts";

type Steps = OmegaDurableTaskStepDefinition[];

export interface NightParts {
  readonly huntSteps: () => Steps;
  readonly proveSteps: (target: ProofTarget, proofDir: string) => Steps;
  readonly fixSteps: (target: ProofTarget, proof: string, taskId: string) => Steps;
}

export interface NightOptions {
  readonly journal: OmegaDurableTaskJournalStore;
  readonly log: Logger;
  readonly runId: string;
  readonly oldFixCommit: string;
  readonly maxSuspects: number;
  readonly proofRoot: string;
  readonly parts: NightParts;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: Sleep;
}

export interface NightResult {
  readonly outcome: "succeeded" | "failed";
  readonly suspects: readonly { name: string; result: SuspectResult }[];
}

/** Runs one task, and tells if it finished. */
async function runTask(
  options: NightOptions,
  taskId: string,
  steps: Steps,
): Promise<boolean> {
  const { journal, log, maxAttempts, retryDelayMs, sleep } = options;
  const result = await runPipeline({ taskId, journal, steps, log, maxAttempts, retryDelayMs, sleep });

  return result.outcome !== "failed";
}

/** Proves one suspect, and fixes it only when the bug is already fixed in the latest release. */
async function proveAndFix(
  options: NightOptions,
  target: ProofTarget,
): Promise<SuspectResult> {
  const proveId = `${options.runId}/prove/${target.name}`;
  const proofDir = resolve(options.proofRoot, proveId.replaceAll("/", "-"));

  if (!(await runTask(options, proveId, options.parts.proveSteps(target, proofDir)))) {
    return "failed";
  }

  const stop = afterProof(await finishedResults(options.journal, proveId));

  if (stop !== null) {
    return stop;
  }

  const fixId = `${options.runId}/fix/${target.name}`;
  const proof = join(proofDir, testFileName(target.name));

  if (!(await runTask(options, fixId, options.parts.fixSteps(target, proof, fixId)))) {
    return "failed";
  }

  return afterFix(await finishedResults(options.journal, fixId));
}

/** Runs the whole night: one hunt, then prove and fix for each top suspect, in rank order. */
export async function runNight(options: NightOptions): Promise<NightResult> {
  const { log, runId } = options;
  const huntId = `${runId}/hunt`;

  if (!(await runTask(options, huntId, options.parts.huntSteps()))) {
    log.warn("night_end", { run: runId, outcome: "failed", reason: "hunt_failed" });

    return { outcome: "failed", suspects: [] };
  }

  const targets = proofTargets(await finishedResults(options.journal, huntId), huntId, options.oldFixCommit);
  const chosen = targets.slice(0, options.maxSuspects);
  const suspects: { name: string; result: SuspectResult }[] = [];

  log.info("night_suspects", { run: runId, found: targets.length, chosen: chosen.length });

  for (const target of chosen) {
    const result = await proveAndFix(options, target);

    log.info("suspect_done", { name: target.name, result });
    suspects.push({ name: target.name, result });
  }

  const outcome = suspects.some((suspect) => suspect.result === "failed") ? "failed" : "succeeded";
  log.info("night_end", { run: runId, outcome, accepted: suspects.filter((s) => s.result === "fix_accepted").length });

  return { outcome, suspects };
}
