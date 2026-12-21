/** Chooses the job to run, and builds its steps with the right AI model. */

import { join, resolve } from "node:path";
import type { OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { aiFixer, patchFileFixer } from "./fix/fixer.ts";
import type { StepOptions } from "./fix/options.ts";
import { createSteps } from "./fix/steps.ts";
import type { Fixer, Suspect } from "./fix/types.ts";
import { createHuntSteps } from "./hunt/steps.ts";
import { DEFAULT_STEP_DELAY_MS } from "./pipeline/fake-steps.ts";
import { createTestWriterSteps } from "./prove/steps.ts";
import { loadProofTarget } from "./prove/suspects.ts";
import { budgetUsd, nonNegativeInt, targetSettings, type MainEnv } from "./settings.ts";
import type { Model, ModelClient } from "./tools/model.ts";
import { openLedger } from "./tools/spend.ts";
import { DEFAULT_TASK_ID } from "./pipeline/start.ts";
import type { Logger } from "./utils/log.ts";

export const DEFAULT_OLD_FIX = "e51d07807ffcdaf18077b9486dadb3dc05b368da";
export const DEFAULT_HUNT_TASK_ID = "commit-e51d0780/hunt";
export const DEFAULT_RUN_ID = "commit-e51d0780";
const JOBS = ["fix", "hunt", "prove", "night"] as const;
export const TEST_WRITER_TRIES = 3;

export type Job = (typeof JOBS)[number];

const DEFAULT_SUSPECT: Suspect = {
  name: "ASCII85Decode",
  file: "pypdf/filters.py",
  oldFixCommit: DEFAULT_OLD_FIX,
};

export const HAIKU: Model = {
  id: "anthropic/claude-haiku-5.5",
  inputUsdPerMillion: 0.1,
  outputUsdPerMillion: 0.5,
  maxOutputTokens: 8000,
};

export const FIXER_MODELS = [HAIKU, HAIKU, HAIKU];

/** Returns the client for AI calls with its spending limit, and throws when there is no key. */
export function modelClient(
  env: MainEnv,
  dataDir: string,
): ModelClient {
  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OPENROUTER_API_KEY is not set, add it to .env");
  }

  return {
    apiKey: env.OPENROUTER_API_KEY,
    ledger: openLedger(join(dataDir, "spend.jsonl"), budgetUsd(env.BUG_SIBLINGS_BUDGET_USD)),
  };
}

/** Returns the ready patch when one is given, or else the AI fixer with its spending limit. */
export function chooseFixer(
  env: MainEnv,
  target: Pick<StepOptions, "targetDir" | "baseRef" | "sourceDir">,
  dataDir: string,
): Fixer {
  if (env.BUG_SIBLINGS_PATCH) {
    return patchFileFixer(resolve(env.BUG_SIBLINGS_PATCH), target.targetDir, target.baseRef);
  }

  return aiFixer({
    client: modelClient(env, dataDir),
    models: FIXER_MODELS,
    repoDir: target.targetDir,
    baseRef: target.baseRef,
    sourceDir: target.sourceDir,
    suspect: DEFAULT_SUSPECT,
  });
}

/** Returns the task id of a job when none is given. */
export function defaultTaskId(
  job: Job,
  env: MainEnv,
): string {
  if (job === "hunt") {
    return DEFAULT_HUNT_TASK_ID;
  }

  if (job === "night") {
    return DEFAULT_RUN_ID;
  }

  if (job === "prove") {
    return `${env.BUG_SIBLINGS_HUNT_TASK_ID || DEFAULT_HUNT_TASK_ID}/prove/${env.BUG_SIBLINGS_SUSPECT || "top"}`;
  }

  return DEFAULT_TASK_ID;
}

/** Reads which job to run, and throws for an unknown one. */
export function chosenJob(value: string | undefined): Job {
  const job = JOBS.find((name) => name === (value || "fix"));

  if (job === undefined) {
    throw new Error(`BUG_SIBLINGS_JOB must be ${JOBS.join(", ")}, not "${value}"`);
  }

  return job;
}

/** Creates the steps of the chosen job, or nothing when no target repository is given. */
export async function chooseSteps(
  env: MainEnv,
  job: Exclude<Job, "night">,
  taskId: string,
  dataDir: string,
  log: Logger,
): Promise<OmegaDurableTaskStepDefinition[] | undefined> {
  const target = targetSettings(env);

  if (target === null) {
    return undefined;
  }

  if (job === "hunt") {
    return createHuntSteps({
      log,
      client: modelClient(env, dataDir),
      model: HAIKU,
      repoDir: target.targetDir,
      baseRef: target.baseRef,
      sourceDir: target.sourceDir,
      oldFixCommit: env.BUG_SIBLINGS_OLD_FIX || DEFAULT_OLD_FIX,
    });
  }

  if (job === "prove") {
    const oldFixCommit = env.BUG_SIBLINGS_OLD_FIX || DEFAULT_OLD_FIX;
    const huntTaskId = env.BUG_SIBLINGS_HUNT_TASK_ID || DEFAULT_HUNT_TASK_ID;

    return createTestWriterSteps({
      ...target,
      log,
      client: modelClient(env, dataDir),
      model: HAIKU,
      maxTries: TEST_WRITER_TRIES,
      target: await loadProofTarget(dataDir, huntTaskId, oldFixCommit, env.BUG_SIBLINGS_SUSPECT),
      repoDir: target.targetDir,
      proofDir: join(dataDir, "proofs", taskId.replaceAll("/", "-")),
    });
  }

  const delayMs = nonNegativeInt(env.BUG_SIBLINGS_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS);

  return createSteps({ ...target, log, taskId, delayMs, fixer: chooseFixer(env, target, dataDir) });
}
