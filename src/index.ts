/** Entry point that starts or restarts the night run. */

import { join } from "node:path";
import { chooseSteps, chosenJob, defaultTaskId } from "./jobs.ts";
import { startNight } from "./night/start.ts";
import { DEFAULT_STEP_DELAY_MS } from "./pipeline/fake-steps.ts";
import { startPipeline } from "./pipeline/start.ts";
import { nonNegativeInt, type MainEnv } from "./settings.ts";
import { LockHeldError } from "./utils/lock.ts";
import { createLogger } from "./utils/log.ts";

/** Runs the pipeline and returns the exit code: 0 done, 1 failed, 2 another copy is running. */
export async function main(env: MainEnv = process.env): Promise<number> {
  const dataDir = env.BUG_SIBLINGS_DATA_DIR || ".omega";
  const log = createLogger({ file: env.BUG_SIBLINGS_LOG_FILE || join(dataDir, "pipeline.log") });
  const stepDelayMs = nonNegativeInt(env.BUG_SIBLINGS_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS);
  const job = chosenJob(env.BUG_SIBLINGS_JOB);
  const taskId = env.BUG_SIBLINGS_TASK_ID || defaultTaskId(job, env);

  try {
    if (job === "night") {
      const night = await startNight(env, dataDir, log);
      log.info("run_end", { outcome: night.outcome });

      return night.outcome === "failed" ? 1 : 0;
    }

    const steps = await chooseSteps(env, job, taskId, dataDir, log);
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
