/** The three steps of one try: make a fix, save it on a branch, and judge it. */

import { copyFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { applyPatch, changedFiles, commitAll, commitId, startCleanBranch } from "../tools/git.ts";
import { judgeFix, rejected } from "../tools/judge.ts";
import type { StepOptions } from "./options.ts";
import { earlierTries, resultOf, tryStepId } from "./results.ts";

/** Returns the branch name that keeps the fix of a task. */
export function fixBranch(taskId: string): string {
  return `fix/${taskId.replaceAll("/", "-")}`;
}

/** Returns the path of the new test inside the target repository. */
function addedTestPath(proof: string): string {
  return join("tests", basename(proof));
}

/** Creates `fix`, which saves the patch in the journal so that it is never paid for twice. */
export function createFixStep(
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
export function createOpenPrStep(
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
export function createJudgeStep(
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
      const oldMemory = resultOf(priorResults, "prove").memoryGrowthBytes;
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
              oldMemoryGrowthBytes: typeof oldMemory === "number" ? oldMemory : undefined,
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
