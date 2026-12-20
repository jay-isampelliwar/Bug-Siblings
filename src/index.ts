/** Entry point that starts or restarts the night run. */

import { join, resolve } from "node:path";
import { aiFixer, patchFileFixer, type Fixer, type Suspect } from "./fixer.ts";
import { LockHeldError } from "./lock.ts";
import { createLogger } from "./log.ts";
import { DEFAULT_STEP_DELAY_MS, DEFAULT_TASK_ID, startPipeline } from "./pipeline.ts";
import { createSteps, type StepOptions } from "./steps.ts";
import type { Model } from "./tools/model.ts";
import { openLedger } from "./tools/spend.ts";

const DEFAULT_PROOF = "proofs/test_ascii85_limit.py";
const PROOF_TIMEOUT_MS = 120_000;
const OLD_TESTS = ["-m", "not enable_socket and not slow", "tests"];
const OLD_TESTS_TIMEOUT_MS = 600_000;
const DEFAULT_BUDGET_USD = 0.5;

const DEFAULT_SUSPECT: Suspect = {
  name: "ASCII85Decode",
  file: "pypdf/filters.py",
  oldFixCommit: "e51d07807ffcdaf18077b9486dadb3dc05b368da",
};

const CHEAP_MODEL: Model = {
  id: "anthropic/claude-haiku-5.5",
  inputUsdPerMillion: 0.1,
  outputUsdPerMillion: 0.5,
  maxOutputTokens: 8000,
};

const STRONG_MODEL: Model = {
  id: "anthropic/claude-sonnet-5.5",
  inputUsdPerMillion: 2,
  outputUsdPerMillion: 10,
  maxOutputTokens: 8000,
};

const FIXER_MODELS = [CHEAP_MODEL, CHEAP_MODEL, STRONG_MODEL];

export interface MainEnv {
  readonly [name: string]: string | undefined;
}

/** Reads a whole number of 0 or more, or returns the fallback. */
export function nonNegativeInt(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/** Reads an amount of 0 or more, or throws, so that a typing mistake can not raise the spending limit. */
export function budgetUsd(value: string | undefined): number {
  if (value === undefined || value.trim() === "") {
    return DEFAULT_BUDGET_USD;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`BUG_SIBLINGS_BUDGET_USD must be a number of 0 or more, not "${value}"`);
  }

  return parsed;
}

/** Returns the settings of the real steps, or null when no target repository is given. */
export function targetSettings(env: MainEnv): Omit<StepOptions, "log" | "taskId" | "delayMs" | "fixer"> | null {
  if (!env.TARGET_REPO_DIR) {
    return null;
  }

  const home = env.HOME ?? "";
  const targetDir = resolve(env.TARGET_REPO_DIR);

  return {
    targetDir,
    baseRef: env.TARGET_BASE_REF || "night",
    sourceDir: "pypdf",
    targetPython: env.TARGET_PYTHON || join(home, "pypdf-venv/bin/python"),
    latestPython: env.LATEST_PYTHON || join(home, "pypdf-latest-venv/bin/python"),
    proof: resolve(env.BUG_SIBLINGS_PROOF || DEFAULT_PROOF),
    timeoutMs: PROOF_TIMEOUT_MS,
    oldTests: OLD_TESTS,
    oldTestsTimeoutMs: OLD_TESTS_TIMEOUT_MS,
    sandbox: { writableRepo: targetDir, hidden: [resolve(".env"), join(home, ".tirion")] },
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

  if (!env.OPENROUTER_API_KEY) {
    throw new Error("OPENROUTER_API_KEY is not set, add it to .env or give a ready patch in BUG_SIBLINGS_PATCH");
  }

  return aiFixer({
    client: {
      apiKey: env.OPENROUTER_API_KEY,
      ledger: openLedger(join(dataDir, "spend.jsonl"), budgetUsd(env.BUG_SIBLINGS_BUDGET_USD)),
    },
    models: FIXER_MODELS,
    repoDir: target.targetDir,
    baseRef: target.baseRef,
    sourceDir: target.sourceDir,
    suspect: DEFAULT_SUSPECT,
  });
}

/** Runs the pipeline and returns the exit code: 0 done, 1 failed, 2 another copy is running. */
export async function main(env: MainEnv = process.env): Promise<number> {
  const dataDir = env.BUG_SIBLINGS_DATA_DIR || ".omega";
  const log = createLogger({ file: env.BUG_SIBLINGS_LOG_FILE || join(dataDir, "pipeline.log") });
  const stepDelayMs = nonNegativeInt(env.BUG_SIBLINGS_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS);
  const taskId = env.BUG_SIBLINGS_TASK_ID || DEFAULT_TASK_ID;
  const target = targetSettings(env);

  const steps = target
    ? createSteps({ ...target, log, taskId, delayMs: stepDelayMs, fixer: chooseFixer(env, target, dataDir) })
    : undefined;

  try {
    const result = await startPipeline({
      dataDir,
      log,
      taskId,
      stepDelayMs,
      steps,
    });

    log.info("run_end", { outcome: result.outcome, epoch: result.epochId });

    return result.outcome === "failed" ? 1 : 0;
  } catch (error) {
    if (error instanceof LockHeldError) {
      log.warn("already_running", { message: error.message });

      return 2;
    }

    throw error;
  }
}

if (import.meta.main) {
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));

  process.exitCode = await main();
}
