/** Real steps of one suspect; `fix` only reads a ready patch until the AI writes it, and `learn` is still fake. */

import { copyFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import type { Logger } from "./log.ts";
import { createFakeSteps, type PipelineStepId } from "./pipeline.ts";
import { applyPatch, changedFiles, checkoutClean, commitAll, commitId, startCleanBranch } from "./tools/git.ts";
import { judgeFix, rejected } from "./tools/judge.ts";
import { runPytest, type PytestResult } from "./tools/pytest.ts";

export interface StepOptions {
  readonly log: Logger;
  readonly taskId: string;
  readonly targetDir: string;
  readonly baseRef: string;
  readonly sourceDir: string;
  readonly targetPython: string;
  readonly latestPython: string;
  readonly proof: string;
  readonly timeoutMs: number;
  readonly oldTests: readonly string[];
  readonly oldTestsTimeoutMs: number;
  readonly patchFile: string | null;
  readonly delayMs?: number;
}

type PriorResults = Readonly<Record<string, JsonValue>>;

/** Returns the saved result of an earlier step, or an empty one when it has none. */
function resultOf(
  priorResults: PriorResults,
  stepId: PipelineStepId,
): Record<string, JsonValue> {
  return (priorResults[stepId] ?? {}) as Record<string, JsonValue>;
}

/** Returns the branch name that keeps the fix of a task. */
export function fixBranch(taskId: string): string {
  return `fix/${taskId.replaceAll("/", "-")}`;
}

/** Returns the path of the new test inside the target repository. */
function addedTestPath(proof: string): string {
  return join("tests", basename(proof));
}

/** Tells if the test result shows that the bug is there, and throws when the test is broken. */
function showsBug(result: PytestResult): boolean {
  if (result.outcome === "error") {
    throw new Error(`the proof test is broken: ${result.reason}`);
  }

  return result.outcome !== "passed";
}

/** Returns why the later steps must not run, or null when they can. */
export function stopReason(priorResults: PriorResults): string | null {
  if (resultOf(priorResults, "prove").proved !== true) {
    return "not_proved";
  }

  return resultOf(priorResults, "safety_check").decision === "continue" ? null : "held_for_private_report";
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
      checkoutClean(options.targetDir, options.baseRef);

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
      });

      const decision = showsBug(result) ? "held" : "continue";
      options.log.info("step_done", { step: "safety_check", decision });

      return { result: { decision } };
    },
  };
}

/** Creates `fix`, which saves the patch in the journal so that it is never made twice. */
function createFixStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "fix",
    stepKind: "activity",
    handler: () => {
      options.log.info("step_run", { step: "fix", patch: options.patchFile ?? "none" });

      const patch = options.patchFile === null ? "" : readFileSync(options.patchFile, "utf8");
      options.log.info("step_done", { step: "fix", patch_bytes: Buffer.byteLength(patch) });

      return { result: { patch } };
    },
  };
}

/** Creates `open_pr`, which commits the patch and the new test on a local branch of the target. */
function createOpenPrStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "open_pr",
    stepKind: "activity",
    handler: ({ priorResults }) => {
      const patch = String(resultOf(priorResults, "fix").patch ?? "");

      if (patch.trim() === "") {
        options.log.info("step_not_needed", { step: "open_pr", reason: "no_patch" });

        return { result: null };
      }

      const branch = fixBranch(options.taskId);
      options.log.info("step_run", { step: "open_pr", branch });

      startCleanBranch(options.targetDir, branch, options.baseRef);
      applyPatch(options.targetDir, patch);
      copyFileSync(options.proof, join(options.targetDir, addedTestPath(options.proof)));

      const commit = commitAll(options.targetDir, `Fix ${options.taskId}`);
      const files = changedFiles(options.targetDir, options.baseRef);
      options.log.info("step_done", { step: "open_pr", branch, commit, files: files.join(",") });

      return { result: { branch, commit, files } };
    },
  };
}

/** Creates `judge`, which saves the verdict of the tests on the committed fix. */
function createJudgeStep(options: StepOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "judge",
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const commit = String(resultOf(priorResults, "open_pr").commit ?? "");
      options.log.info("step_run", { step: "judge", commit: commit || "none" });

      const verdict =
        commit !== ""
          ? await judgeFix({
              repoDir: options.targetDir,
              base: commitId(options.targetDir, options.baseRef),
              commit,
              sourceDir: options.sourceDir,
              addedTest: addedTestPath(options.proof),
              python: options.targetPython,
              proof: options.proof,
              proofTimeoutMs: options.timeoutMs,
              oldTests: options.oldTests,
              oldTestsTimeoutMs: options.oldTestsTimeoutMs,
            })
          : rejected("fix_exists", "no patch was made");

      options.log.info("step_done", {
        step: "judge",
        accepted: verdict.accepted,
        failed_check: verdict.failedCheck ?? "none",
        reason: verdict.reason,
      });

      return { result: { ...verdict } };
    },
  };
}

/** Creates all steps of one suspect, in order. */
export function createSteps(options: StepOptions): OmegaDurableTaskStepDefinition[] {
  const learnStep = createFakeSteps({ log: options.log, delayMs: options.delayMs }).slice(-1);
  const laterSteps = [createFixStep(options), createOpenPrStep(options), createJudgeStep(options), ...learnStep];

  return [
    createProveStep(options),
    createSafetyCheckStep(options),
    ...laterSteps.map((step) => unlessStopped(step, options.log)),
  ];
}
