/** Steps that let AI write a test for one suspect, and plain code check that it really fails. */

import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { definitionOf } from "../utils/outline.ts";
import { checkoutClean, fileAt, showCommit } from "../tools/git.ts";
import { askModel } from "../tools/model.ts";
import { checkTest, saveTest } from "./check.ts";
import { buildTestQuestion, parseTestCode } from "./question.ts";
import type { RefusedTest, TestWriterOptions } from "./types.ts";

type PriorResults = Readonly<Record<string, JsonValue>>;

/** Returns the step id of a try, where the first try keeps the plain name. */
function tryId(
  stepId: "write_test" | "check_test",
  tryNumber: number,
): string {
  return tryNumber === 1 ? stepId : `${stepId}_${tryNumber}`;
}

/** Returns the saved result of an earlier step, or an empty one. */
function resultOf(
  priorResults: PriorResults,
  stepId: string,
): Record<string, JsonValue> {
  return (priorResults[stepId] ?? {}) as Record<string, JsonValue>;
}

/** Returns the tests of earlier tries that were refused, with the reason. */
function refusedTests(
  priorResults: PriorResults,
  tryNumber: number,
): RefusedTest[] {
  return Array.from({ length: tryNumber - 1 }, (_value, index) => {
    const written = resultOf(priorResults, tryId("write_test", index + 1));
    const check = resultOf(priorResults, tryId("check_test", index + 1));

    return { code: String(written.code ?? ""), reason: String(check.reason ?? ""), output: String(check.output ?? "") };
  });
}

/** Tells if an earlier try already gave a test that proves the bug. */
function alreadyProved(
  priorResults: PriorResults,
  tryNumber: number,
): boolean {
  return Array.from({ length: tryNumber - 1 }, (_value, index) => index + 1).some(
    (number) => resultOf(priorResults, tryId("check_test", number)).proved === true,
  );
}

/** Returns the test code of an answer, or an empty text when the answer has another shape. */
function readTestCode(text: string): string {
  try {
    return parseTestCode(text);
  } catch {
    return "";
  }
}

/** Creates `write_test`, which asks the model for a test and saves its code in the journal. */
function createWriteStep(
  options: TestWriterOptions,
  tryNumber: number,
): OmegaDurableTaskStepDefinition {
  const stepId = tryId("write_test", tryNumber);
  const { target, repoDir } = options;

  return {
    stepId,
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      if (alreadyProved(priorResults, tryNumber)) {
        options.log.info("step_not_needed", { step: stepId, reason: "already_proved" });

        return { result: { code: "", costUsd: 0 } };
      }

      options.log.info("step_run", { step: stepId, suspect: target.name });
      checkoutClean(repoDir, options.baseRef);

      const code = definitionOf(fileAt(repoDir, options.baseRef, target.file), target.name) ?? "";
      const oldFix = showCommit(repoDir, target.oldFixCommit, ".");
      const question = buildTestQuestion(target, oldFix, code, refusedTests(priorResults, tryNumber));
      const answer = await askModel(options.client, options.model, question);
      const written = answer.complete ? readTestCode(answer.text) : "";
      options.log.info("step_done", { step: stepId, cost_usd: answer.costUsd, lines: written.split("\n").length - 1 });

      return { result: { code: written, costUsd: answer.costUsd } };
    },
  };
}

/** Creates `check_test`, which saves the test as a file and runs it on the old code. */
function createCheckStep(
  options: TestWriterOptions,
  tryNumber: number,
): OmegaDurableTaskStepDefinition {
  const stepId = tryId("check_test", tryNumber);

  return {
    stepId,
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const code = String(resultOf(priorResults, tryId("write_test", tryNumber)).code ?? "");

      if (alreadyProved(priorResults, tryNumber) || code === "") {
        const reason = alreadyProved(priorResults, tryNumber) ? "already_proved" : "no test was written";
        options.log.info("step_not_needed", { step: stepId, reason });

        return { result: { proved: false, reason, output: "", latest: "not_run" } };
      }

      options.log.info("step_run", { step: stepId });

      const path = saveTest(options.proofDir, options.target.name, code);
      const check = await checkTest(options, path, code);
      options.log.info("step_done", { step: stepId, proved: check.proved, latest: check.latest, reason: check.reason });

      if (check.proved) {
        options.log.info("proof_saved", { path });
      }

      return { result: { ...check } };
    },
  };
}

/** Creates the tries that write and check a test for one suspect. */
export function createTestWriterSteps(options: TestWriterOptions): OmegaDurableTaskStepDefinition[] {
  return Array.from({ length: options.maxTries }, (_value, index) => [
    createWriteStep(options, index + 1),
    createCheckStep(options, index + 1),
  ]).flat();
}
