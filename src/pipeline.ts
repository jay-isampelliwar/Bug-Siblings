/** Durable pipeline of one suspect, built on Omega's saved steps. */

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  planOmegaDurableTaskRecovery,
  runOmegaDurableTaskEpoch,
  SqliteOmegaDurableTaskJournalStore,
  type JsonValue,
  type OmegaDurableTaskEpochReceipt,
  type OmegaDurableTaskJournalStore,
  type OmegaDurableTaskRecoveryPlan,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import { acquireLock } from "./utils/lock.ts";
import { createLogger, type Logger } from "./utils/log.ts";

export const PIPELINE_STEP_IDS = ["prove", "safety_check", "fix", "open_pr", "judge", "learn"] as const;
export type PipelineStepId = (typeof PIPELINE_STEP_IDS)[number];

export const DEFAULT_TASK_ID = "commit-e51d0780/ASCII85Decode";
export const DEFAULT_STEP_DELAY_MS = 5000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_DELAY_MS = 60_000;

export type Sleep = (ms: number) => Promise<void>;

/** Waits for the given time with the real timer. */
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export interface FakeStepOptions {
  readonly log: Logger;
  readonly delayMs?: number;
  readonly sleep?: Sleep;
}

/** Creates the six fake steps, each of which only logs and waits. */
export function createFakeSteps(options: FakeStepOptions): OmegaDurableTaskStepDefinition[] {
  const delayMs = options.delayMs ?? DEFAULT_STEP_DELAY_MS;
  const sleep = options.sleep ?? realSleep;

  return PIPELINE_STEP_IDS.map((stepId) => ({
    stepId,
    stepKind: "activity" as const,
    handler: async (context) => {
      options.log.info("step_run", { step: stepId, epoch: context.epochId, sequence: context.sequence });
      await sleep(delayMs);
      options.log.info("step_done", { step: stepId, epoch: context.epochId });

      return { result: { step: stepId, fake: true } };
    },
  }));
}

export interface RunPipelineOptions {
  readonly taskId: string;
  readonly journal: OmegaDurableTaskJournalStore;
  readonly steps: readonly OmegaDurableTaskStepDefinition[];
  readonly log: Logger;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: Sleep;
}

export interface PipelineResult {
  readonly outcome: "succeeded" | "already_complete" | "failed";
  readonly taskId: string;
  readonly epochId: string | null;
  readonly attempts: number;
  readonly takenOverStepIds: readonly string[];
  readonly receipt?: OmegaDurableTaskEpochReceipt;
}

/** Returns the number in an `attempt-N` id, or 0 for any other id. */
export function attemptNumber(epochId: string): number {
  const match = /^attempt-(\d+)$/.exec(epochId);

  return match ? Number(match[1]) : 0;
}

/** Returns the epoch id of an attempt number. */
export function attemptEpochId(attempt: number): string {
  return `attempt-${attempt}`;
}

/** Returns the newest attempt number saved for a task, or 0 when there is none. */
async function latestAttempt(
  journal: OmegaDurableTaskJournalStore,
  taskId: string,
): Promise<number> {
  const records = await journal.list({ taskId });

  return records.reduce((latest, record) => Math.max(latest, attemptNumber(record.epochId ?? "")), 0);
}

/** Returns the results of all steps that finished in any earlier epoch, by step id. */
async function finishedResults(
  journal: OmegaDurableTaskJournalStore,
  taskId: string,
): Promise<ReadonlyMap<string, JsonValue>> {
  const records = await journal.list({ taskId });
  const finished = records.filter((record) => record.status === "succeeded");

  return new Map(finished.map((record) => [record.stepId, record.result ?? null]));
}

/** Replaces each finished step with one that only returns its saved result. */
function reuseFinishedSteps(
  steps: readonly OmegaDurableTaskStepDefinition[],
  finished: ReadonlyMap<string, JsonValue>,
): OmegaDurableTaskStepDefinition[] {
  return steps.map((step) => {
    const result = finished.get(step.stepId);

    if (result === undefined) {
      return step;
    }

    return { ...step, handler: () => ({ result }) };
  });
}

/** Logs what Omega found about an earlier epoch. */
function logPlan(
  log: Logger,
  plan: OmegaDurableTaskRecoveryPlan,
): void {
  log.info("recovery_plan", {
    epoch: plan.epochId,
    decision: plan.decision,
    status: plan.recoveryStatus,
    next_step: plan.nextStepId,
    completed: plan.completedStepIds.join(",") || "none",
    started_unfinished: plan.startedStepIds.join(",") || "none",
    unsafe_started: plan.unsafeStartedStepIds.join(",") || "none",
    failed: plan.failedStepIds.join(",") || "none",
  });
}

/** Runs or recovers one task, waiting longer before each new attempt; the caller must hold the lock. */
export async function runPipeline(options: RunPipelineOptions): Promise<PipelineResult> {
  const { taskId, journal, steps, log } = options;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const sleep = options.sleep ?? realSleep;
  const expectedStepIds = steps.map((step) => step.stepId);
  const takenOver: string[] = [];
  let attempts = 0;

  for (;;) {
    const latest = await latestAttempt(journal, taskId);
    let epochId = attemptEpochId(latest + 1);
    let takeOverStepIds: readonly string[] = [];

    if (latest > 0) {
      const plan = await planOmegaDurableTaskRecovery({
        taskId,
        epochId: attemptEpochId(latest),
        journal,
        expectedStepIds,
        staleAfterMs: 0,
      });

      logPlan(log, plan);

      if (plan.failedStepIds.length === 0) {
        if (plan.completedStepIds.length === expectedStepIds.length) {
          log.info("task_already_complete", { task: taskId, epoch: plan.epochId });

          return { outcome: "already_complete", taskId, epochId: plan.epochId, attempts, takenOverStepIds: takenOver };
        }

        epochId = plan.epochId;
        takeOverStepIds = plan.unsafeStartedStepIds;
      } else {
        log.warn("epoch_failed_earlier", { epoch: plan.epochId, failed: plan.failedStepIds.join(","), next_epoch: epochId });
      }
    }

    if (attempts >= maxAttempts) {
      log.warn("task_gave_up", { task: taskId, max_attempts: maxAttempts });

      return { outcome: "failed", taskId, epochId: null, attempts, takenOverStepIds: takenOver };
    }

    if (attempts > 0) {
      const waitMs = retryDelayMs * attempts;

      log.info("retry_wait", { task: taskId, wait_ms: waitMs, next_epoch: epochId });
      await sleep(waitMs);
    }

    attempts++;

    if (takeOverStepIds.length > 0) {
      takenOver.push(...takeOverStepIds);
      log.warn("takeover", { epoch: epochId, steps: takeOverStepIds.join(",") });
    }

    log.info("epoch_start", { task: taskId, epoch: epochId, attempt: attemptNumber(epochId) });

    const finished = await finishedResults(journal, taskId);

    for (const stepId of expectedStepIds) {
      if (finished.has(stepId)) {
        log.info("step_skipped", { step: stepId, reason: "already_succeeded" });
      }
    }

    const receipt = await runOmegaDurableTaskEpoch({
      taskId,
      epochId,
      steps: reuseFinishedSteps(steps, finished),
      journal,
      takeOverStepIds,
    });

    for (const step of receipt.steps) {
      if (step.status === "failed") {
        log.warn("step_failed", { step: step.stepId, error: step.error });
      }
    }

    log.info("epoch_end", { task: taskId, epoch: epochId, status: receipt.status, summary: receipt.summary });

    if (receipt.status === "succeeded") {
      return { outcome: "succeeded", taskId, epochId, attempts, takenOverStepIds: takenOver, receipt };
    }
  }
}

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
