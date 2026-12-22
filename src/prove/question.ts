/** The question that asks an AI model for a test that proves one suspect. */

import { section } from "../utils/text.ts";
import { proofRule } from "./kinds.ts";
import type { ProofTarget, RefusedTest } from "./types.ts";

const SYSTEM_PROMPT = `You write one pytest file that proves a bug in a Python library.

An old commit fixed a mistake in one place, and added a test for it. Another function may have the same mistake.
Write a test that fails now because of this mistake, and passes after a correct fix like the old one.

Rules:
- Reach the function through the public API of the library when you can, such as the main reader or writer class.
  Import from a module whose name starts with _ only when there is no other way.
  Plain code checks that the function really runs.
- Do not replace any library code with fake code, such as monkeypatch or mock. Only real behaviour counts.
- Check the same thing that the test of the old commit checks.
- When the mistake is about memory or time, also check that the work stops early, not only that an error comes.
- Build the bad input inside the test. Do not read files and do not use the internet.
- The test must end in less than 30 seconds and use less than 2 GB of memory, also before a fix.
- A test that fails for another reason, such as a wrong import or a wrong name, proves nothing.

Answer with the full Python file in test_code.`;

const TEST_SCHEMA = {
  type: "object",
  properties: { test_code: { type: "string" } },
  required: ["test_code"],
  additionalProperties: false,
};

/** Writes the question with the old fix, the suspect code, and what went wrong in earlier tries. */
export function buildTestQuestion(
  target: ProofTarget,
  oldFix: string,
  code: string,
  refused: readonly RefusedTest[],
): { system: string; prompt: string; schema: Readonly<Record<string, unknown>> } {
  const earlier = refused.map((test, index) =>
    section(
      `refused_test_${index + 1}`,
      [section("test_code", test.code), section("reason", test.reason), section("test_output", test.output)].join("\n"),
    ),
  );

  const parts = [
    section("mistake", target.mistake),
    section("old_fix", oldFix),
    section("suspect_code", code),
    section("possible_input", target.trigger),
    section("what_counts_as_proof", proofRule(target.kind)),
    ...earlier,
    `Write the test for ${target.name} in ${target.file}.`,
  ];

  return { system: SYSTEM_PROMPT, prompt: parts.join("\n\n"), schema: TEST_SCHEMA };
}

/** Reads the test code from the answer, and throws when it has another shape. */
export function parseTestCode(text: string): string {
  const { test_code: code } = JSON.parse(text) as { test_code?: unknown };

  if (typeof code !== "string" || code.trim() === "") {
    throw new Error("the answer has no test_code");
  }

  return code.endsWith("\n") ? code : `${code}\n`;
}
