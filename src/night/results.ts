/** Reads what the prove and fix tasks of one suspect found, from their saved steps. */

import type { JsonValue } from "@future-agi/omega-core";

export type SuspectResult =
  | "fix_accepted"
  | "fix_refused"
  | "not_proved"
  | "held_open_in_latest"
  | "held_latest_unknown"
  | "failed";

type Saved = ReadonlyMap<string, JsonValue>;

/** Returns the saved result of one step, or an empty one. */
function resultOf(
  saved: Saved,
  stepId: string,
): Record<string, JsonValue> {
  return (saved.get(stepId) ?? {}) as Record<string, JsonValue>;
}

/** Returns the results of all tries of a step, such as `judge`, `judge_2` and `judge_3`. */
function tries(
  saved: Saved,
  stepId: string,
): Record<string, JsonValue>[] {
  const ids = [...saved.keys()].filter((id) => id === stepId || id.startsWith(`${stepId}_`));

  return ids.map((id) => resultOf(saved, id));
}

/** Decides from the prove task if the fix can start: null when it can, or else the reason why not. */
export function afterProof(saved: Saved): SuspectResult | null {
  const proof = tries(saved, "check_test").find((check) => check.proved === true);

  if (proof === undefined) {
    return "not_proved";
  }

  if (proof.latest === "passed") {
    return null;
  }

  return proof.latest === "failed" ? "held_open_in_latest" : "held_latest_unknown";
}

/** Decides from the fix task if a fix was accepted. */
export function afterFix(saved: Saved): SuspectResult {
  if (tries(saved, "judge").some((verdict) => verdict.accepted === true)) {
    return "fix_accepted";
  }

  return resultOf(saved, "safety_check").decision === "continue" ? "fix_refused" : "held_open_in_latest";
}
