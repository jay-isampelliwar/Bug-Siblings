/** Makes the patch for a proved bug, with an AI model or from a ready file. */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyPatch, checkoutClean, showCommit, uncommittedPatch } from "./tools/git.ts";
import { askModel, type Model, type ModelClient, type Question } from "./tools/model.ts";

export interface EarlierTry {
  readonly patch: string;
  readonly reason: string;
  readonly output: string;
}

export interface FixRequest {
  readonly proof: string;
  readonly failure: string;
  readonly earlierTries: readonly EarlierTry[];
}

export interface FixResult {
  readonly patch: string;
  readonly problem: string;
  readonly model: string;
  readonly costUsd: number;
}

export interface Fixer {
  readonly maxTries: number;
  readonly makeFix: (request: FixRequest) => Promise<FixResult>;
}

export interface Suspect {
  readonly name: string;
  readonly file: string;
  readonly oldFixCommit: string;
}

export interface AiFixerOptions {
  readonly client: ModelClient;
  readonly models: readonly Model[];
  readonly repoDir: string;
  readonly baseRef: string;
  readonly sourceDir: string;
  readonly suspect: Suspect;
}

interface Edit {
  readonly old_text: string;
  readonly new_text: string;
}

const SYSTEM_PROMPT = `You fix one bug in a Python library.

An old commit fixed a mistake in one place. The same mistake is still in another place, and a test proves it.
Fix that other place in the way the old commit and the code around it do it.

Rules:
- Make the smallest change that removes the cause of the bug. Do not write code only for the values in the test.
- Normal inputs must give the same result as before, because all old tests run after your change.
- Stop bad input before it uses much memory or time, when that is possible.
- Follow the style and names of the file.

Answer with edits. Each edit replaces old_text with new_text in the given file.
old_text must be copied exactly from the file, with its spaces, and must be found only once in the file.`;

const EDITS_SCHEMA = {
  type: "object",
  properties: {
    edits: {
      type: "array",
      items: {
        type: "object",
        properties: { old_text: { type: "string" }, new_text: { type: "string" } },
        required: ["old_text", "new_text"],
        additionalProperties: false,
      },
    },
  },
  required: ["edits"],
  additionalProperties: false,
};

/** Puts a text inside a named tag, so the model can tell the parts from each other. */
function section(
  name: string,
  text: string,
): string {
  return `<${name}>\n${text}\n</${name}>`;
}

/** Writes the question with the old fix, the code, the failing test, and what went wrong in earlier tries. */
export function buildQuestion(
  suspect: Suspect,
  oldFix: string,
  source: string,
  request: FixRequest,
): Question {
  const earlierTries = request.earlierTries.map((earlier, index) =>
    section(
      `refused_try_${index + 1}`,
      [section("patch", earlier.patch), section("reason", earlier.reason), section("test_output", earlier.output)].join("\n"),
    ),
  );

  const parts = [
    section("old_fix", oldFix),
    section("file", source),
    section("failing_test", readFileSync(request.proof, "utf8")),
    section("test_result", request.failure),
    ...earlierTries,
    `The file is ${suspect.file}. Fix ${suspect.name} in it.`,
  ];

  return { system: SYSTEM_PROMPT, prompt: parts.join("\n\n"), schema: EDITS_SCHEMA };
}

/** Reads the edits from the answer, and throws when it has another shape. */
export function parseEdits(text: string): Edit[] {
  const { edits } = JSON.parse(text) as { edits?: unknown };

  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error("the answer has no edits");
  }

  return edits.map((edit: Partial<Edit>) => {
    if (typeof edit.old_text !== "string" || typeof edit.new_text !== "string" || edit.old_text === "") {
      throw new Error("an edit has no old_text or new_text");
    }

    return { old_text: edit.old_text, new_text: edit.new_text };
  });
}

/** Returns the source after all edits, and throws when an old text is not found exactly once. */
export function applyEdits(
  source: string,
  edits: readonly Edit[],
): string {
  return edits.reduce((current, edit) => {
    const count = current.split(edit.old_text).length - 1;

    if (count !== 1) {
      throw new Error(`old_text was found ${count} times, it must be found once: ${edit.old_text.slice(0, 200)}`);
    }

    return current.replace(edit.old_text, () => edit.new_text);
  }, source);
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
