import { InMemoryOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { runPipeline } from "../../src/pipeline/run.ts";
import { countingSteps, recordingLogger, TASK, waitFor } from "../helpers/pipeline.ts";

describe("runPipeline", () => {
  it("runs every step once on a fresh journal", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const log = recordingLogger();
    const result = await runPipeline({ taskId: TASK, journal, steps: countingSteps(counts), log });

    expect(result).toMatchObject({ outcome: "succeeded", epochId: "attempt-1", attempts: 1, takenOverStepIds: [] });
    expect(counts).toEqual({ prove: 1, safety_check: 1, fix: 1, open_pr: 1, judge: 1, learn: 1 });
  });

  it("does nothing when the task already finished", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const log = recordingLogger();
    await runPipeline({ taskId: TASK, journal, steps: countingSteps(counts), log });
    const again = await runPipeline({ taskId: TASK, journal, steps: countingSteps(counts), log });

    expect(again).toMatchObject({ outcome: "already_complete", epochId: "attempt-1", attempts: 0 });
    expect(Object.values(counts)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(log.events("task_already_complete")).toHaveLength(1);
  });

  it("recovers a step cut in the middle: takes it over and skips finished steps", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};

    void runOmegaDurableTaskEpoch({
      taskId: TASK,
      epochId: "attempt-1",
      journal,
      steps: countingSteps(counts, (stepId) => (stepId === "fix" ? new Promise<void>(() => {}) : undefined)),
    });
    await waitFor(() => counts.fix === 1);

    expect(counts).toEqual({ prove: 1, safety_check: 1, fix: 1 });

    const log = recordingLogger();
    const result = await runPipeline({ taskId: TASK, journal, steps: countingSteps(counts), log });

    expect(result).toMatchObject({ outcome: "succeeded", epochId: "attempt-1", takenOverStepIds: ["fix"] });
    expect(counts).toEqual({ prove: 1, safety_check: 1, fix: 2, open_pr: 1, judge: 1, learn: 1 });
    expect(log.events("recovery_plan")[0]?.fields).toMatchObject({
      decision: "needs_review",
      unsafe_started: "fix",
      completed: "prove,safety_check",
    });

    expect(log.events("takeover")[0]?.fields).toMatchObject({ steps: "fix" });
    expect(log.events("step_skipped").map((entry) => entry.fields.step)).toEqual(["prove", "safety_check"]);
  });

  it("is refused without the takeover", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    void runOmegaDurableTaskEpoch({
      taskId: TASK,
      epochId: "attempt-1",
      journal,
      steps: countingSteps(counts, (stepId) => (stepId === "fix" ? new Promise<void>(() => {}) : undefined)),
    });
    await waitFor(() => counts.fix === 1);

    const receipt = await runOmegaDurableTaskEpoch({
      taskId: TASK,
      epochId: "attempt-1",
      journal,
      steps: countingSteps(counts),
    });

    expect(receipt.status).toBe("failed");
    expect(counts.fix).toBe(1);
  });

  it("keeps tasks apart in one journal", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const log = recordingLogger();
    await runPipeline({ taskId: "a/one", journal, steps: countingSteps(counts), log });
    const second = await runPipeline({ taskId: "b/two", journal, steps: countingSteps(counts), log });

    expect(second.outcome).toBe("succeeded");
    expect(counts.prove).toBe(2);
  });
});
