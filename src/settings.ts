/** Settings from the environment, and their default values. */

import { join, resolve } from "node:path";
import type { StepOptions } from "./fix/options.ts";

const DEFAULT_PROOF = "proofs/test_ascii85_limit.py";
const PROOF_TIMEOUT_MS = 120_000;
const OLD_TESTS = ["-m", "not enable_socket and not slow", "tests"];
const OLD_TESTS_TIMEOUT_MS = 600_000;
const DEFAULT_BUDGET_USD = 0.5;

export interface MainEnv {
  readonly [name: string]: string | undefined;
}

/** Reads a whole number of 0 or more, or returns the fallback. */
export function nonNegativeInt(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/** Reads an amount of 0 or more, or throws, so that a typing mistake can not raise the spending limit. */
export function budgetUsd(value: string | undefined): number {
  if (value === undefined || value.trim() === "") {
    return DEFAULT_BUDGET_USD;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`BUG_SIBLINGS_BUDGET_USD must be a number of 0 or more, not "${value}"`);
  }

  return parsed;
}

/** Returns the settings of the real steps, or null when no target repository is given. */
export function targetSettings(env: MainEnv): Omit<StepOptions, "log" | "taskId" | "delayMs" | "fixer"> | null {
  if (!env.TARGET_REPO_DIR) {
    return null;
  }

  const home = env.HOME ?? "";
  const targetDir = resolve(env.TARGET_REPO_DIR);

  return {
    targetDir,
    baseRef: env.TARGET_BASE_REF || "night",
    sourceDir: "pypdf",
    targetPython: env.TARGET_PYTHON || join(home, "pypdf-venv/bin/python"),
    latestPython: env.LATEST_PYTHON || join(home, "pypdf-latest-venv/bin/python"),
    proof: resolve(env.BUG_SIBLINGS_PROOF || DEFAULT_PROOF),
    timeoutMs: PROOF_TIMEOUT_MS,
    oldTests: OLD_TESTS,
    oldTestsTimeoutMs: OLD_TESTS_TIMEOUT_MS,
    sandbox: { writableRepo: targetDir, hidden: [resolve(".env"), join(home, ".tirion")] },
  };
}
