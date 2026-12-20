/** Real steps of one suspect: `prove` and `safety_check` run tests, the later ones are still fake. */

import { tmpdir } from "node:os";
import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import type { Logger } from "./log.ts";
import { createFakeSteps } from "./pipeline.ts";
import { runPytest, type PytestResult } from "./tools/pytest.ts";

export interface StepOptions {
  readonly log: Logger;
  readonly targetDir: string;
  readonly targetPython: string;
  readonly latestPython: string;
  readonly proof: string;
  readonly timeoutMs: number;
  readonly delayMs?: number;
}

type PriorResults = Readonly<Record<string, JsonValue>>;

/** Tells if the test result shows that the bug is there, and throws when the test is broken. */
function showsBug(result: PytestResult): boolean {
  if (result.outcome === "error") {
    throw new Error(`the proof test is broken: ${result.reason}`);
  }

  return result.outcome !== "passed";
}

/** Returns why the later steps must not run, or null when they can. */
export function stopReason(priorResults: PriorResults): string | null {
  const { prove, safety_check: safetyCheck } = priorResults as Record<string, Record<string, JsonValue> | undefined>;

  if (prove?.proved !== true) {
    return "not_proved";
  }

  return safetyCheck?.decision === "continue" ? null : "held_for_private_report";
}

/** Makes a step do nothing when an earlier step has stopped the task. */
function unlessStopped(
  step: OmegaDurableTaskStepDefinition,
  log: Logger,
): OmegaDurableTaskStepDefinition {
  return {
    ...step,
    handler: async (context) => {
      const reason = stopReason(context.priorResults);

      if (reason !== null) {
        log.info("step_not_needed", { step: step.stepId, reason });

        return { result: { stopped: reason } };
      }

      return step.handler?.(context) ?? { result: null };
    },
  };
}

/** Creates `prove`, which passes only when the test shows the bug on the target code. */
function createProveStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "prove",
    stepKind: "activity",
    handler: async () => {
      options.log.info("step_run", { step: "prove", proof: options.proof });

      const result = await runPytest({
        python: options.targetPython,
        cwd: options.targetDir,
        tests: [options.proof],
        timeoutMs: options.timeoutMs,
      });

      const proved = showsBug(result);
      options.log.info("step_done", { step: "prove", proved, outcome: result.outcome, reason: result.reason });

      return { result: { proved, outcome: result.outcome, reason: result.reason } };
    },
  };
}

/** Creates `safety_check`, which holds the task when the bug is still open in the latest release. */
function createSafetyCheckStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "safety_check",
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const { prove } = priorResults as Record<string, Record<string, JsonValue> | undefined>;

      if (prove?.proved !== true) {
        options.log.info("step_not_needed", { step: "safety_check", reason: "not_proved" });

        return { result: { decision: "not_needed" } };
      }

      options.log.info("step_run", { step: "safety_check" });

      const result = await runPytest({
        python: options.latestPython,
        cwd: tmpdir(),
        tests: [options.proof],
        timeoutMs: options.timeoutMs,
      });

      const decision = showsBug(result) ? "held" : "continue";
      options.log.info("step_done", { step: "safety_check", decision });

      return { result: { decision } };
    },
  };
}

/** Creates all steps of one suspect, in order. */
export function createSteps(options: StepOptions): OmegaDurableTaskStepDefinition[] {
  const laterSteps = createFakeSteps({ log: options.log, delayMs: options.delayMs }).slice(2);

  return [
    createProveStep(options),
    createSafetyCheckStep(options),
    ...laterSteps.map((step) => unlessStopped(step, options.log)),
  ];
}
