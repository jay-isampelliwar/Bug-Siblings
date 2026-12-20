/** Starts a task with its lock and its journal file. */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SqliteOmegaDurableTaskJournalStore, type OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { acquireLock } from "../utils/lock.ts";
import { createLogger, type Logger } from "../utils/log.ts";
import { createFakeSteps, type Sleep } from "./fake-steps.ts";
import { runPipeline, type PipelineResult } from "./run.ts";

export const DEFAULT_TASK_ID = "commit-e51d0780/ASCII85Decode";

export interface StartPipelineOptions {
  readonly dataDir: string;
  readonly taskId?: string;
  readonly log?: Logger;
  readonly steps?: readonly OmegaDurableTaskStepDefinition[];
  readonly stepDelayMs?: number;
  readonly sleep?: Sleep;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
}

/** Takes the lock, opens the journal, runs or recovers the task, then frees both. */
export async function startPipeline(options: StartPipelineOptions): Promise<PipelineResult> {
  const log = options.log ?? createLogger();
  const taskId = options.taskId ?? DEFAULT_TASK_ID;

  mkdirSync(options.dataDir, { recursive: true });

  const lock = acquireLock(join(options.dataDir, "pipeline.lock"));

  try {
    log.info("lock_acquired", { pid: process.pid });

    const journal = await SqliteOmegaDurableTaskJournalStore.open(join(options.dataDir, "journal.sqlite"));

    try {
      const steps =
        options.steps ?? createFakeSteps({ log, delayMs: options.stepDelayMs, sleep: options.sleep });

      return await runPipeline({
        taskId,
        journal,
        steps,
        log,
        maxAttempts: options.maxAttempts,
        retryDelayMs: options.retryDelayMs,
        sleep: options.sleep,
      });
    } finally {
      journal.close();
    }
  } finally {
    lock.release();
  }
}
