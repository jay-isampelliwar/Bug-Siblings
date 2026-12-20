/** Reads the saved results of earlier steps, and decides from them if a step must run. */

import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import type { PipelineStepId } from "../pipeline/fake-steps.ts";
import type { Logger } from "../utils/log.ts";
import type { EarlierTry } from "./types.ts";

type PriorResults = Readonly<Record<string, JsonValue>>;

/** Returns the saved result of an earlier step, or an empty one when it has none. */
export function resultOf(
  priorResults: PriorResults,
  stepId: string,
): Record<string, JsonValue> {
  return (priorResults[stepId] ?? {}) as Record<string, JsonValue>;
}

/** Returns the step id of a try, where the first try keeps the plain name. */
export function tryStepId(
  stepId: PipelineStepId,
  tryNumber: number,
): string {
  return tryNumber === 1 ? stepId : `${stepId}_${tryNumber}`;
}

/** Returns all tries before the given one, with the reason why each was refused. */
export function earlierTries(
  priorResults: PriorResults,
  tryNumber: number,
): EarlierTry[] {
  return Array.from({ length: tryNumber - 1 }, (_value, index) => {
    const fix = resultOf(priorResults, tryStepId("fix", index + 1));
    const verdict = resultOf(priorResults, tryStepId("judge", index + 1));

    return {
      patch: String(fix.patch ?? ""),
      reason: String(verdict.reason ?? ""),
      output: String(verdict.output ?? ""),
    };
  });
}

/** Returns why the later steps must not run, or null when they can. */
export function stopReason(priorResults: PriorResults): string | null {
  if (resultOf(priorResults, "prove").proved !== true) {
    return "not_proved";
  }

  return resultOf(priorResults, "safety_check").decision === "continue" ? null : "held_for_private_report";
}

/** Returns why a try must not run, or null when it can. */
export function tryStopReason(
  priorResults: PriorResults,
  tryNumber: number,
): string | null {
  const numbers = Array.from({ length: tryNumber - 1 }, (_value, index) => index + 1);
  const accepted = numbers.some((number) => resultOf(priorResults, tryStepId("judge", number)).accepted === true);

  return stopReason(priorResults) ?? (accepted ? "already_accepted" : null);
}

/** Makes a step do nothing when there is a reason to stop. */
export function unlessStopped(
  step: OmegaDurableTaskStepDefinition,
  log: Logger,
  findReason: (priorResults: PriorResults) => string | null,
): OmegaDurableTaskStepDefinition {
  return {
    ...step,
    handler: async (context) => {
      const reason = findReason(context.priorResults);

      if (reason !== null) {
        log.info("step_not_needed", { step: step.stepId, reason });

        return { result: { stopped: reason } };
      }

      return step.handler?.(context) ?? { result: null };
    },
  };
}
