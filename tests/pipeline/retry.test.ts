import {
  InMemoryOmegaDurableTaskJournalStore,
  runOmegaDurableTaskEpoch,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import { runPipeline } from "../../src/pipeline/run.ts";
import { countingSteps, noSleep, recordingLogger, TASK } from "../helpers/pipeline.ts";

describe("runPipeline after a failed attempt", () => {
  it("starts attempt-2 at the failed step and does not repeat finished steps", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const log = recordingLogger();
    const steps = countingSteps(counts, (stepId, count) => {
      if (stepId === "fix" && count === 1) throw new Error("fix crashed");
    });
    const result = await runPipeline({ taskId: TASK, journal, steps, log, sleep: noSleep });

    expect(result).toMatchObject({ outcome: "succeeded", epochId: "attempt-2", attempts: 2 });
    expect(log.events("epoch_failed_earlier")[0]?.fields).toMatchObject({ epoch: "attempt-1", next_epoch: "attempt-2" });
    expect(log.events("step_failed")[0]?.fields).toMatchObject({ step: "fix" });
    expect(counts).toEqual({ prove: 1, safety_check: 1, fix: 2, open_pr: 1, judge: 1, learn: 1 });
    expect(log.events("step_skipped").map((entry) => entry.fields.step)).toEqual(["prove", "safety_check"]);
  });

  it("gives later steps the saved results of an earlier attempt", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const seen: unknown[] = [];
    let fixRuns = 0;
    const steps: OmegaDurableTaskStepDefinition[] = [
      { stepId: "prove", stepKind: "activity", handler: () => ({ result: { test: "test_ascii85.py" } }) },
      {
        stepId: "fix",
        stepKind: "activity",
        handler: ({ priorResults }) => {
          seen.push(priorResults.prove);
          fixRuns++;

          if (fixRuns === 1) {
            throw new Error("fix crashed");
          }

          return { result: null };
        },
      },
    ];

    await runPipeline({ taskId: TASK, journal, steps, log: recordingLogger(), sleep: noSleep });

    expect(seen).toEqual([{ test: "test_ascii85.py" }, { test: "test_ascii85.py" }]);
  });

  it("keeps finished work when a later attempt is cut before reaching it", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const broken = countingSteps(counts, (stepId) => {
      if (stepId === "judge") throw new Error("judge crashed");
    });

    await runPipeline({ taskId: TASK, journal, steps: broken, log: recordingLogger(), maxAttempts: 1 });

    void runOmegaDurableTaskEpoch({
      taskId: TASK,
      epochId: "attempt-2",
      journal,
      steps: countingSteps({}, () => new Promise<void>(() => {})),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    const result = await runPipeline({ taskId: TASK, journal, steps: countingSteps(counts), log: recordingLogger() });

    expect(result).toMatchObject({ outcome: "succeeded", epochId: "attempt-2" });
    expect(counts).toEqual({ prove: 1, safety_check: 1, fix: 1, open_pr: 1, judge: 2, learn: 1 });
  });

  it("gives up after maxAttempts failed epochs", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const log = recordingLogger();
    const steps = countingSteps(counts, (stepId) => {
      if (stepId === "prove") throw new Error("always broken");
    });
    const result = await runPipeline({ taskId: TASK, journal, steps, log, maxAttempts: 2, sleep: noSleep });

    expect(result).toMatchObject({ outcome: "failed", epochId: null, attempts: 2 });
    expect(counts.prove).toBe(2);
    expect(log.events("task_gave_up")).toHaveLength(1);
  });

  it("waits longer before each new attempt", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const waits: number[] = [];
    const steps = countingSteps({}, () => {
      throw new Error("internet is down");
    });

    await runPipeline({
      taskId: TASK,
      journal,
      steps,
      log: recordingLogger(),
      retryDelayMs: 1000,
      sleep: async (ms) => void waits.push(ms),
    });

    expect(waits).toEqual([1000, 2000]);
  });

  it("gets fresh attempts after a restart, even when the last run gave up", async () => {
    const journal = new InMemoryOmegaDurableTaskJournalStore();
    const counts: Record<string, number> = {};
    const broken = countingSteps({}, () => {
      throw new Error("internet is down");
    });

    const first = await runPipeline({ taskId: TASK, journal, steps: broken, log: recordingLogger(), sleep: noSleep });
    const second = await runPipeline({ taskId: TASK, journal, steps: countingSteps(counts), log: recordingLogger() });

    expect(first).toMatchObject({ outcome: "failed", attempts: 3 });
    expect(second).toMatchObject({ outcome: "succeeded", epochId: "attempt-4", attempts: 1 });
    expect(counts.fix).toBe(1);
  });
});
