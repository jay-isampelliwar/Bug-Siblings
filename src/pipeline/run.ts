/** Runs or recovers one task, built on Omega's saved steps. */

import {
  planOmegaDurableTaskRecovery,
  runOmegaDurableTaskEpoch,
  type OmegaDurableTaskEpochReceipt,
  type OmegaDurableTaskJournalStore,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import type { Logger } from "../utils/log.ts";
import {
  attemptEpochId,
  attemptNumber,
  finishedResults,
  latestAttempt,
  logPlan,
  reuseFinishedSteps,
} from "./attempts.ts";
import { realSleep, type Sleep } from "./fake-steps.ts";

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_DELAY_MS = 60_000;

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
