/** Checks with plain code that a written test really fails because of the suspect. */

import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkoutClean } from "../tools/git.ts";
import { runPytest, type PytestResult } from "../tools/pytest.ts";
import { proofProblem } from "./kinds.ts";
import type { TestCheck, TestWriterOptions } from "./types.ts";

const FAKE_CODE = /\bmonkeypatch\b|\bmock\b|\bMagicMock\b|\bsetattr\(/;

/** Returns the file name of the test for one suspect. */
export function testFileName(name: string): string {
  return `test_${name.replaceAll(/\W+/g, "_").toLowerCase()}.py`;
}

/** Returns a refusal with the reason and the test output. */
function refused(
  reason: string,
  result?: PytestResult,
): TestCheck {
  return { proved: false, reason, output: result?.output ?? "", latest: "not_run" };
}

/** Writes the test to its file and returns the full path, so that pytest finds it from any folder. */
export function saveTest(
  proofDir: string,
  name: string,
  code: string,
): string {
  mkdirSync(proofDir, { recursive: true });

  const path = resolve(proofDir, testFileName(name));
  writeFileSync(path, code);

  return path;
}

/** Accepts a test that really runs the suspect and fails on the old code; it also runs it on the latest release. */
export async function checkTest(
  options: TestWriterOptions,
  path: string,
  code: string,
): Promise<TestCheck> {
  if (FAKE_CODE.test(code)) {
    return refused("the test replaces library code with fake code, so it does not show what the real code does");
  }

  checkoutClean(options.repoDir, options.baseRef);

  const { file, name } = options.target;
  const run = (python: string, cwd: string): Promise<PytestResult> =>
    runPytest({
      python,
      cwd,
      tests: [path],
      timeoutMs: options.timeoutMs,
      sandbox: options.sandbox,
      watchFunction: { file, name },
      measureMemory: true,
    });

  const old = await run(options.targetPython, options.repoDir);

  if (old.outcome === "passed") {
    return refused("the test passes on the old code, so it shows no bug", old);
  }

  if (old.outcome === "error") {
    return refused(`the test is broken: ${old.reason}`, old);
  }

  if (old.functionCalled !== true) {
    return refused(`the test never runs ${name}, so it can not show its mistake`, old);
  }

  const problem = proofProblem(options.target.kind, name, old);

  if (problem !== null) {
    return refused(problem, old);
  }

  const latest = await run(options.latestPython, tmpdir());

  return { proved: true, reason: `${old.outcome}: ${old.reason}`, output: old.output, latest: latest.outcome };
}
