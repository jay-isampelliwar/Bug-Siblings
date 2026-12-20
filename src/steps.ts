/** Real steps of one suspect, with more tries of `fix`, `open_pr` and `judge` when a fix is refused; `learn` is still fake. */

import { copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import type { EarlierTry, Fixer } from "./fixer.ts";
import { createFakeSteps, type PipelineStepId } from "./pipeline/fake-steps.ts";
import { applyPatch, changedFiles, checkoutClean, commitAll, commitId, startCleanBranch } from "./tools/git.ts";
import { judgeFix, rejected } from "./tools/judge.ts";
import { runPytest, type PytestResult } from "./tools/pytest.ts";
import type { Sandbox } from "./tools/sandbox.ts";
import type { Logger } from "./utils/log.ts";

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
  readonly fixer: Fixer;
  readonly sandbox?: Sandbox;
  readonly delayMs?: number;
}

type PriorResults = Readonly<Record<string, JsonValue>>;

/** Returns the saved result of an earlier step, or an empty one when it has none. */
function resultOf(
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
function earlierTries(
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

/** Returns why a try must not run, or null when it can. */
function tryStopReason(
  priorResults: PriorResults,
  tryNumber: number,
): string | null {
  const numbers = Array.from({ length: tryNumber - 1 }, (_value, index) => index + 1);
  const accepted = numbers.some((number) => resultOf(priorResults, tryStepId("judge", number)).accepted === true);

  return stopReason(priorResults) ?? (accepted ? "already_accepted" : null);
}

/** Makes a step do nothing when there is a reason to stop. */
function unlessStopped(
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
        sandbox: options.sandbox,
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
        sandbox: options.sandbox,
      });

      const decision = showsBug(result) ? "held" : "continue";
      options.log.info("step_done", { step: "safety_check", decision });

      return { result: { decision } };
    },
  };
}

/** Creates `fix`, which saves the patch in the journal so that it is never paid for twice. */
function createFixStep(
  options: StepOptions,
  tryNumber: number,
): OmegaDurableTaskStepDefinition {
  const stepId = tryStepId("fix", tryNumber);

  return {
    stepId,
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      options.log.info("step_run", { step: stepId });

      const fix = await options.fixer.makeFix({
        proof: options.proof,
        failure: String(resultOf(priorResults, "prove").reason ?? ""),
        earlierTries: earlierTries(priorResults, tryNumber),
      });

      options.log.info("step_done", {
        step: stepId,
        model: fix.model,
        cost_usd: fix.costUsd,
        patch_bytes: Buffer.byteLength(fix.patch),
        problem: fix.problem || "none",
      });

      return { result: { ...fix } };
    },
  };
}

/** Creates `open_pr`, which commits the patch and the new test on a local branch of the target. */
function createOpenPrStep(
  options: StepOptions,
  tryNumber: number,
): OmegaDurableTaskStepDefinition {
  const stepId = tryStepId("open_pr", tryNumber);

  return {
    stepId,
    stepKind: "activity",
    handler: ({ priorResults }) => {
      const patch = String(resultOf(priorResults, tryStepId("fix", tryNumber)).patch ?? "");

      if (patch.trim() === "") {
        options.log.info("step_not_needed", { step: stepId, reason: "no_patch" });

        return { result: null };
      }

      const branch = fixBranch(options.taskId);
      options.log.info("step_run", { step: stepId, branch });

      startCleanBranch(options.targetDir, branch, options.baseRef);
      applyPatch(options.targetDir, patch);
      copyFileSync(options.proof, join(options.targetDir, addedTestPath(options.proof)));

      const commit = commitAll(options.targetDir, `Fix ${options.taskId}`);
      const files = changedFiles(options.targetDir, options.baseRef);
      options.log.info("step_done", { step: stepId, branch, commit, files: files.join(",") });

      return { result: { branch, commit, files } };
    },
  };
}

/** Creates `judge`, which saves the verdict of the tests on the committed fix. */
function createJudgeStep(
  options: StepOptions,
  tryNumber: number,
): OmegaDurableTaskStepDefinition {
  const stepId = tryStepId("judge", tryNumber);

  return {
    stepId,
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const problem = String(resultOf(priorResults, tryStepId("fix", tryNumber)).problem ?? "");
      const commit = String(resultOf(priorResults, tryStepId("open_pr", tryNumber)).commit ?? "");
      options.log.info("step_run", { step: stepId, commit: commit || "none" });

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
              sandbox: options.sandbox,
            })
          : rejected("fix_exists", problem || "no patch was made");

      options.log.info("step_done", {
        step: stepId,
        accepted: verdict.accepted,
        failed_check: verdict.failedCheck ?? "none",
        reason: verdict.reason,
      });

      return { result: { ...verdict } };
    },
  };
}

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
