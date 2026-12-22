/** Verdict on a committed fix, given only by plain code and tests. */

import { changedFiles, checkoutClean } from "./git.ts";
import { runPytest } from "./pytest.ts";
import type { Sandbox } from "./sandbox.ts";

export const MEMORY_BUG_MIN_BYTES = 50_000_000;
const MAX_MEMORY_SHARE = 0.5;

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
  readonly oldMemoryGrowthBytes?: number;
  readonly sandbox?: Sandbox;
}

export type JudgeCheck = "fix_exists" | "changed_files" | "new_test" | "memory" | "old_tests";

export interface Verdict {
  readonly accepted: boolean;
  readonly failedCheck: JudgeCheck | null;
  readonly reason: string;
  readonly output: string;
}

/** Returns a verdict that refuses the fix. */
export function rejected(
  failedCheck: JudgeCheck,
  reason: string,
  output = "",
): Verdict {
  return { accepted: false, failedCheck, reason, output };
}

/** Returns why the fix still uses about as much memory as the old code, or null when it is fine. */
export function memoryProblem(
  oldGrowth: number | undefined,
  fixGrowth: number | undefined,
): string | null {
  if (oldGrowth === undefined || oldGrowth < MEMORY_BUG_MIN_BYTES) {
    return null;
  }

  if (fixGrowth === undefined) {
    return "the memory of the new test could not be measured";
  }

  if (fixGrowth <= oldGrowth * MAX_MEMORY_SHARE) {
    return null;
  }

  const [fixMb, oldMb] = [fixGrowth, oldGrowth].map((bytes) => Math.round(bytes / 1_000_000));
  const growth = `memory grew by ${fixMb} MB with the fix and by ${oldMb} MB on the old code`;

  return `the fix stops too late: ${growth}, so check the size before the big work`;
}

/** Accepts a fix that changes only source files, passes the new test with less memory, and breaks no old test. */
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
    sandbox: options.sandbox,
    measureMemory: true,
  });

  if (newTest.outcome !== "passed") {
    return rejected("new_test", `${newTest.outcome}: ${newTest.reason}`, newTest.output);
  }

  const memory = memoryProblem(options.oldMemoryGrowthBytes, newTest.memoryGrowthBytes);

  if (memory !== null) {
    return rejected("memory", memory, newTest.output);
  }

  const oldTests = await runPytest({
    python,
    cwd: repoDir,
    tests: options.oldTests,
    timeoutMs: options.oldTestsTimeoutMs,
    sandbox: options.sandbox,
  });

  if (oldTests.outcome !== "passed") {
    return rejected("old_tests", `${oldTests.outcome}: ${oldTests.reason}`, oldTests.output);
  }

  return { accepted: true, failedCheck: null, reason: "", output: "" };
}
