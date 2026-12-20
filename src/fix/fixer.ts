/** Makes the patch for a proved bug, with an AI model or from a ready file. */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPatch, checkoutClean, showCommit, uncommittedPatch } from "../tools/git.ts";
import { askModel, type Model, type ModelClient } from "../tools/model.ts";
import { applyEdits, parseEdits } from "./edits.ts";
import { buildQuestion } from "./question.ts";
import type { Fixer, Suspect } from "./types.ts";

export interface AiFixerOptions {
  readonly client: ModelClient;
  readonly models: readonly Model[];
  readonly repoDir: string;
  readonly baseRef: string;
  readonly sourceDir: string;
  readonly suspect: Suspect;
}

/** Creates a fixer that asks one model in each try, and leaves the repository clean. */
export function aiFixer(options: AiFixerOptions): Fixer {
  const { client, models, repoDir, baseRef, suspect } = options;
  const path = join(repoDir, suspect.file);

  return {
    maxTries: models.length,
    makeFix: async (request) => {
      const model = models[request.earlierTries.length];

      if (model === undefined) {
        throw new Error(`there is no model for try ${request.earlierTries.length + 1}`);
      }

      checkoutClean(repoDir, baseRef);

      const source = readFileSync(path, "utf8");
      const oldFix = showCommit(repoDir, suspect.oldFixCommit, options.sourceDir);
      const answer = await askModel(client, model, buildQuestion(suspect, oldFix, source, request));
      const paid = { model: model.id, costUsd: answer.costUsd };

      if (!answer.complete) {
        return { ...paid, patch: "", problem: "the answer was cut before its end" };
      }

      try {
        writeFileSync(path, applyEdits(source, parseEdits(answer.text)));

        return { ...paid, patch: uncommittedPatch(repoDir), problem: "" };
      } catch (error) {
        return { ...paid, patch: "", problem: `the edits do not fit: ${(error as Error).message}` };
      } finally {
        checkoutClean(repoDir, baseRef);
      }
    },
  };
}

/** Creates a fixer that reads a ready patch, to try the pipeline without AI. */
export function patchFileFixer(
  patchFile: string,
  repoDir: string,
  baseRef: string,
): Fixer {
  return {
    maxTries: 1,
    makeFix: async () => {
      const patch = readFileSync(patchFile, "utf8");
      const free = { model: "none", costUsd: 0 };

      checkoutClean(repoDir, baseRef);

      try {
        applyPatch(repoDir, patch);

        return { ...free, patch, problem: "" };
      } catch (error) {
        return { ...free, patch: "", problem: `the patch does not fit: ${(error as Error).message}` };
      } finally {
        checkoutClean(repoDir, baseRef);
      }
    },
  };
}
