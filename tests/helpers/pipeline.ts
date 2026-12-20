/** Helpers for tests that run the pipeline. */

import type { OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { PIPELINE_STEP_IDS } from "../../src/pipeline/fake-steps.ts";
import type { LogFields, Logger } from "../../src/utils/log.ts";

export interface LogEntry {
  readonly level: "info" | "warn";
  readonly event: string;
  readonly fields: LogFields;
}

/** Creates a logger that keeps all lines for the test. */
export function recordingLogger(): Logger & { readonly entries: LogEntry[]; events(name: string): LogEntry[] } {
  const entries: LogEntry[] = [];

  return {
    entries,
    events: (name) => entries.filter((entry) => entry.event === name),
    info: (event, fields = {}) => void entries.push({ level: "info", event, fields }),
    warn: (event, fields = {}) => void entries.push({ level: "warn", event, fields }),
  };
}

/** Waits for nothing, so that tests are fast. */
export const noSleep = async (): Promise<void> => {};

export const TASK = "commit-e51d0780/ASCII85Decode";

/** Counts how often each step body ran. */
export function countingSteps(
  counts: Record<string, number>,
  behaviour: (stepId: string, count: number) => Promise<void> | void = () => {},
): OmegaDurableTaskStepDefinition[] {
  return PIPELINE_STEP_IDS.map((stepId) => ({
    stepId,
    stepKind: "activity" as const,
    handler: async () => {
      counts[stepId] = (counts[stepId] ?? 0) + 1;
      await behaviour(stepId, counts[stepId] ?? 0);

      return { result: { step: stepId } };
    },
  }));
}

/** Wait until `check` is true (polling), or fail after 5 seconds. */
export async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;

  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not reached in 5 seconds");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
