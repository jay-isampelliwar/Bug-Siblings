/** The kinds of mistake that a test can prove, and what plain code must see before it counts as proof. */

import type { Opinion } from "../hunt/types.ts";
import { HARMLESS_GROWTH } from "../hunt/ranking.ts";
import { MEMORY_BUG_MIN_BYTES } from "../tools/judge.ts";
import type { PytestResult } from "../tools/pytest.ts";

const LOOP_MIN_DEPTH = 100;
const LOOP_MIN_SECONDS = 2;

export type MistakeKind = "endless_loop" | "too_much_output" | "other";

const PROOF_RULES: Readonly<Record<MistakeKind, string>> = {
  endless_loop:
    "Plain code counts it only when the function does not end by itself: it calls itself more than " +
    `${LOOP_MIN_DEPTH} times, or one call runs ${LOOP_MIN_SECONDS} seconds or more before the test stops it.`,
  too_much_output:
    `Plain code counts it only when the memory grows by ${MEMORY_BUG_MIN_BYTES / 1_000_000} MB or more on the old code.`,
  other: "Plain code counts it when the test fails while the function runs.",
};

/** Returns the kind of mistake from the facts of the Hunter, not from its opinion. */
export function mistakeKind(opinion: Opinion): MistakeKind {
  if (opinion.stops === false) {
    return "endless_loop";
  }

  return opinion.growth > HARMLESS_GROWTH ? "too_much_output" : "other";
}

/** Returns what plain code must see, to tell the test writer. */
export function proofRule(kind: MistakeKind): string {
  return PROOF_RULES[kind];
}

/** Returns why a failing test does not show this kind of mistake, or null when it does. */
export function proofProblem(
  kind: MistakeKind,
  name: string,
  old: PytestResult,
): string | null {
  if (kind === "endless_loop") {
    const endless =
      old.outcome === "timeout" ||
      old.stillRunning === true ||
      (old.maxCallDepth ?? 0) > LOOP_MIN_DEPTH ||
      (old.longestCallSeconds ?? 0) >= LOOP_MIN_SECONDS;

    return endless ? null : `the test fails, but ${name} ended by itself, so it does not show an endless loop`;
  }

  if (kind === "too_much_output" && (old.memoryGrowthBytes ?? 0) < MEMORY_BUG_MIN_BYTES) {
    const grewMb = Math.round((old.memoryGrowthBytes ?? 0) / 1_000_000);

    return `the test fails, but memory grew by only ${grewMb} MB, so it does not show too much output`;
  }

  return null;
}
