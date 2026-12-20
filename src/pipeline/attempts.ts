/** Reads earlier attempts of a task from the journal, so that finished steps are not repeated. */

import type {
  JsonValue,
  OmegaDurableTaskJournalStore,
  OmegaDurableTaskRecoveryPlan,
  OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import type { Logger } from "../utils/log.ts";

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
export async function latestAttempt(
  journal: OmegaDurableTaskJournalStore,
  taskId: string,
): Promise<number> {
  const records = await journal.list({ taskId });

  return records.reduce((latest, record) => Math.max(latest, attemptNumber(record.epochId ?? "")), 0);
}

/** Returns the results of all steps that finished in any earlier epoch, by step id. */
export async function finishedResults(
  journal: OmegaDurableTaskJournalStore,
  taskId: string,
): Promise<ReadonlyMap<string, JsonValue>> {
  const records = await journal.list({ taskId });
  const finished = records.filter((record) => record.status === "succeeded");

  return new Map(finished.map((record) => [record.stepId, record.result ?? null]));
}

/** Replaces each finished step with one that only returns its saved result. */
export function reuseFinishedSteps(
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
export function logPlan(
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
