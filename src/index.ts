/** Entry point that starts or restarts the night run. */

import { join } from "node:path";
import { LockHeldError } from "./lock.ts";
import { createLogger } from "./log.ts";
import { DEFAULT_STEP_DELAY_MS, DEFAULT_TASK_ID, startPipeline } from "./pipeline.ts";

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

/** Runs the pipeline and returns the exit code: 0 done, 1 failed, 2 another copy is running. */
export async function main(env: MainEnv = process.env): Promise<number> {
  const dataDir = env.BUG_SIBLINGS_DATA_DIR || ".omega";
  const log = createLogger({ file: env.BUG_SIBLINGS_LOG_FILE || join(dataDir, "pipeline.log") });

  try {
    const result = await startPipeline({
      dataDir,
      log,
      taskId: env.BUG_SIBLINGS_TASK_ID || DEFAULT_TASK_ID,
      stepDelayMs: nonNegativeInt(env.BUG_SIBLINGS_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS),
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
