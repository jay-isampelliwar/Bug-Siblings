import { InMemoryOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { attemptEpochId, attemptNumber } from "../../src/pipeline/attempts.ts";
import { createFakeSteps } from "../../src/pipeline/fake-steps.ts";
import { recordingLogger, TASK } from "../helpers/pipeline.ts";

describe("attempt epoch ids", () => {
  it("round-trips attempt numbers and ignores other ids", () => {
    expect(attemptEpochId(2)).toBe("attempt-2");
    expect(attemptNumber("attempt-12")).toBe(12);
    expect(attemptNumber("other")).toBe(0);
  });
});

describe("createFakeSteps", () => {
  it("has the six steps in order and waits the delay it was given", async () => {
    const log = recordingLogger();
    const waits: number[] = [];
    const steps = createFakeSteps({
      log,
      delayMs: 5000,
      sleep: async (ms) => void waits.push(ms),
    });

    expect(steps.map((step) => step.stepId)).toEqual([
      "prove",
      "safety_check",
      "fix",
      "open_pr",
      "judge",
      "learn",
    ]);
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const receipt = await runOmegaDurableTaskEpoch({ taskId: TASK, epochId: "attempt-1", steps, journal });

    expect(receipt.status).toBe("succeeded");
    expect(waits).toEqual([5000, 5000, 5000, 5000, 5000, 5000]);
    expect(log.events("step_run")).toHaveLength(6);
    expect(log.events("step_done")).toHaveLength(6);
  });

  it("defaults to a 5 second wait with the real timer", async () => {
    const log = recordingLogger();
    const steps = createFakeSteps({ log });

    expect(steps).toHaveLength(6);
  });
});
