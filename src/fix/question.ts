/** The question that asks an AI model for a fix. */

import { readFileSync } from "node:fs";
import type { Question } from "../tools/model.ts";
import { section } from "../utils/text.ts";
import type { FixRequest, Suspect } from "./types.ts";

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
