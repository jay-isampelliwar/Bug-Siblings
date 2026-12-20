/** Entry point that starts or restarts the night run. */

import { join, resolve } from "node:path";
import { LockHeldError } from "./lock.ts";
import { createLogger } from "./log.ts";
import { DEFAULT_STEP_DELAY_MS, DEFAULT_TASK_ID, startPipeline } from "./pipeline.ts";
import { createSteps, type StepOptions } from "./steps.ts";

const DEFAULT_PROOF = "proofs/test_ascii85_limit.py";
const PROOF_TIMEOUT_MS = 120_000;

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

/** Returns the settings of the real steps, or null when no target repository is given. */
export function targetSettings(env: MainEnv): Omit<StepOptions, "log" | "delayMs"> | null {
  if (!env.TARGET_REPO_DIR) {
    return null;
  }

  return {
    targetDir: resolve(env.TARGET_REPO_DIR),
    targetPython: env.TARGET_PYTHON || join(env.HOME ?? "", "pypdf-venv/bin/python"),
    latestPython: env.LATEST_PYTHON || join(env.HOME ?? "", "pypdf-latest-venv/bin/python"),
    proof: resolve(env.BUG_SIBLINGS_PROOF || DEFAULT_PROOF),
    timeoutMs: PROOF_TIMEOUT_MS,
  };
}

/** Runs the pipeline and returns the exit code: 0 done, 1 failed, 2 another copy is running. */
export async function main(env: MainEnv = process.env): Promise<number> {
  const dataDir = env.BUG_SIBLINGS_DATA_DIR || ".omega";
  const log = createLogger({ file: env.BUG_SIBLINGS_LOG_FILE || join(dataDir, "pipeline.log") });
  const stepDelayMs = nonNegativeInt(env.BUG_SIBLINGS_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS);
  const target = targetSettings(env);

  try {
    const result = await startPipeline({
      dataDir,
      log,
      taskId: env.BUG_SIBLINGS_TASK_ID || DEFAULT_TASK_ID,
      stepDelayMs,
      steps: target ? createSteps({ ...target, log, delayMs: stepDelayMs }) : undefined,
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
