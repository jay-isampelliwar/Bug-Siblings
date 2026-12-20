/** All steps of one suspect, with more tries when a fix is refused; `learn` is still fake. */

import type { OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { createFakeSteps } from "../pipeline/fake-steps.ts";
import type { StepOptions } from "./options.ts";
import { createProveStep, createSafetyCheckStep } from "./proof-steps.ts";
import { stopReason, tryStopReason, unlessStopped } from "./results.ts";
import { createFixStep, createJudgeStep, createOpenPrStep } from "./try-steps.ts";

/** Creates the steps of one try, which run only when no earlier fix was accepted. */
function createTry(
  options: StepOptions,
  tryNumber: number,
): OmegaDurableTaskStepDefinition[] {
  const steps = [
    createFixStep(options, tryNumber),
    createOpenPrStep(options, tryNumber),
    createJudgeStep(options, tryNumber),
  ];

  return steps.map((step) => unlessStopped(step, options.log, (results) => tryStopReason(results, tryNumber)));
}

/** Creates all steps of one suspect, in order. */
export function createSteps(options: StepOptions): OmegaDurableTaskStepDefinition[] {
  const tries = Array.from({ length: options.fixer.maxTries }, (_value, index) => createTry(options, index + 1));
  const learnStep = createFakeSteps({ log: options.log, delayMs: options.delayMs }).slice(-1);

  return [
    createProveStep(options),
    createSafetyCheckStep(options),
    ...tries.flat(),
    ...learnStep.map((step) => unlessStopped(step, options.log, stopReason)),
  ];
}
