/** The step names of one bug, and fake steps that only log and wait. */

import type { OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import type { Logger } from "../utils/log.ts";

export const PIPELINE_STEP_IDS = ["prove", "safety_check", "fix", "open_pr", "judge", "learn"] as const;

export type PipelineStepId = (typeof PIPELINE_STEP_IDS)[number];

export const DEFAULT_STEP_DELAY_MS = 5000;

export type Sleep = (ms: number) => Promise<void>;

/** Waits for the given time with the real timer. */
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
