/** Starts a task with its lock and its journal file. */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  SqliteOmegaDurableTaskJournalStore,
  type OmegaDurableTaskJournalStore,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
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

/** Takes the lock and opens the journal, does the work, then frees both. */
export async function withLockAndJournal<T>(
  dataDir: string,
  log: Logger,
  work: (journal: OmegaDurableTaskJournalStore) => Promise<T>,
): Promise<T> {
  mkdirSync(dataDir, { recursive: true });

  const lock = acquireLock(join(dataDir, "pipeline.lock"));

  try {
    log.info("lock_acquired", { pid: process.pid });

    const journal = await SqliteOmegaDurableTaskJournalStore.open(join(dataDir, "journal.sqlite"));

    try {
      return await work(journal);
    } finally {
      journal.close();
    }
  } finally {
    lock.release();
  }
}

/** Takes the lock, opens the journal, runs or recovers the task, then frees both. */
export async function startPipeline(options: StartPipelineOptions): Promise<PipelineResult> {
  const log = options.log ?? createLogger();
  const steps = options.steps ?? createFakeSteps({ log, delayMs: options.stepDelayMs, sleep: options.sleep });

  return withLockAndJournal(options.dataDir, log, (journal) =>
    runPipeline({
      taskId: options.taskId ?? DEFAULT_TASK_ID,
      journal,
      steps,
      log,
      maxAttempts: options.maxAttempts,
      retryDelayMs: options.retryDelayMs,
      sleep: options.sleep,
    }),
  );
}
