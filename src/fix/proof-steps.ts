/** Steps that run the proof on the old code and on the latest release. */

import { tmpdir } from "node:os";
import type { OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { checkoutClean } from "../tools/git.ts";
import { runPytest, type PytestResult } from "../tools/pytest.ts";
import type { StepOptions } from "./options.ts";
import { resultOf } from "./results.ts";

/** Tells if the test result shows that the bug is there, and throws when the test is broken. */
function showsBug(result: PytestResult): boolean {
  if (result.outcome === "error") {
    throw new Error(`the proof test is broken: ${result.reason}`);
  }

  return result.outcome !== "passed";
}

/** Creates `prove`, which passes only when the test shows the bug on the target code. */
export function createProveStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "prove",
    stepKind: "activity",
    handler: async () => {
      options.log.info("step_run", { step: "prove", proof: options.proof });
      checkoutClean(options.targetDir, options.baseRef);

      const result = await runPytest({
        python: options.targetPython,
        cwd: options.targetDir,
        tests: [options.proof],
        timeoutMs: options.timeoutMs,
        sandbox: options.sandbox,
      });

      const proved = showsBug(result);
      options.log.info("step_done", { step: "prove", proved, outcome: result.outcome, reason: result.reason });

      return { result: { proved, outcome: result.outcome, reason: result.reason } };
    },
  };
}

/** Creates `safety_check`, which holds the task when the bug is still open in the latest release. */
export function createSafetyCheckStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "safety_check",
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      if (resultOf(priorResults, "prove").proved !== true) {
        options.log.info("step_not_needed", { step: "safety_check", reason: "not_proved" });

        return { result: { decision: "not_needed" } };
      }

      options.log.info("step_run", { step: "safety_check" });

      const result = await runPytest({
        python: options.latestPython,
        cwd: tmpdir(),
        tests: [options.proof],
        timeoutMs: options.timeoutMs,
        sandbox: options.sandbox,
      });

      const decision = showsBug(result) ? "held" : "continue";
      options.log.info("step_done", { step: "safety_check", decision });

      return { result: { decision } };
    },
  };
}
