/** Verdict on a committed fix, given only by plain code and tests. */

import { changedFiles, checkoutClean } from "./git.ts";
import { runPytest } from "./pytest.ts";

export interface JudgeOptions {
  readonly repoDir: string;
  readonly base: string;
  readonly commit: string;
  readonly sourceDir: string;
  readonly addedTest: string;
  readonly python: string;
  readonly proof: string;
  readonly proofTimeoutMs: number;
  readonly oldTests: readonly string[];
  readonly oldTestsTimeoutMs: number;
}

export type JudgeCheck = "fix_exists" | "changed_files" | "new_test" | "old_tests";

export interface Verdict {
  readonly accepted: boolean;
  readonly failedCheck: JudgeCheck | null;
  readonly reason: string;
}

/** Returns a verdict that refuses the fix. */
export function rejected(
  failedCheck: JudgeCheck,
  reason: string,
): Verdict {
  return { accepted: false, failedCheck, reason };
}

/** Accepts a fix only when it touches source files alone, passes the new test, and breaks no old test. */
export async function judgeFix(options: JudgeOptions): Promise<Verdict> {
  const { repoDir, python } = options;

  checkoutClean(repoDir, options.commit);

  const changed = changedFiles(repoDir, options.base).filter((file) => file !== options.addedTest);
  const notAllowed = changed.filter((file) => !file.startsWith(`${options.sourceDir}/`));

  if (changed.length === 0) {
    return rejected("fix_exists", "no source file was changed");
  }

  if (notAllowed.length > 0) {
    return rejected("changed_files", `files outside ${options.sourceDir}/ were changed: ${notAllowed.join(", ")}`);
  }

  const newTest = await runPytest({
    python,
    cwd: repoDir,
    tests: [options.proof],
    timeoutMs: options.proofTimeoutMs,
  });

  if (newTest.outcome !== "passed") {
    return rejected("new_test", `${newTest.outcome}: ${newTest.reason}`);
  }

  const oldTests = await runPytest({
    python,
    cwd: repoDir,
    tests: options.oldTests,
    timeoutMs: options.oldTestsTimeoutMs,
  });

  if (oldTests.outcome !== "passed") {
    return rejected("old_tests", `${oldTests.outcome}: ${oldTests.reason}`);
  }

  return { accepted: true, failedCheck: null, reason: "" };
}
