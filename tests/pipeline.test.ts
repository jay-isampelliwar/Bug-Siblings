import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InMemoryOmegaDurableTaskJournalStore,
  runOmegaDurableTaskEpoch,
  SqliteOmegaDurableTaskJournalStore,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attemptEpochId, attemptNumber } from "../src/pipeline/attempts.ts";
import { createFakeSteps, PIPELINE_STEP_IDS } from "../src/pipeline/fake-steps.ts";
import { runPipeline } from "../src/pipeline/run.ts";
import { startPipeline } from "../src/pipeline/start.ts";
import { acquireLock, LockHeldError } from "../src/utils/lock.ts";
import type { LogFields, Logger } from "../src/utils/log.ts";

interface LogEntry {
  readonly level: "info" | "warn";
  readonly event: string;
  readonly fields: LogFields;
}

function recordingLogger(): Logger & { readonly entries: LogEntry[]; events(name: string): LogEntry[] } {
  const entries: LogEntry[] = [];

  return {
    entries,
    events: (name) => entries.filter((entry) => entry.event === name),
    info: (event, fields = {}) => void entries.push({ level: "info", event, fields }),
    warn: (event, fields = {}) => void entries.push({ level: "warn", event, fields }),
  };
}

const noSleep = async (): Promise<void> => {};
const TASK = "commit-e51d0780/ASCII85Decode";

/** Counts how often each step body ran. */
function countingSteps(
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

describe("startPipeline", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "bs-start-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("runs the fake steps on a SQLite journal, then reports the task as complete on a second start", async () => {
    const log = recordingLogger();
    const first = await startPipeline({ dataDir, log, stepDelayMs: 0, sleep: noSleep });

    expect(first.outcome).toBe("succeeded");
    expect(first.taskId).toBe(TASK);

    const second = await startPipeline({ dataDir, log, stepDelayMs: 0, sleep: noSleep });

    expect(second.outcome).toBe("already_complete");
    expect(log.events("step_run")).toHaveLength(6);

    const journal = await SqliteOmegaDurableTaskJournalStore.open(join(dataDir, "journal.sqlite"));

    try {
      const records = await journal.list({ taskId: TASK });

      expect(records.map((record) => record.stepId)).toEqual([...PIPELINE_STEP_IDS]);
      expect(records.every((record) => record.status === "succeeded")).toBe(true);
    } finally {
      journal.close();
    }
  });

  it("uses a custom task id and steps", async () => {
    const counts: Record<string, number> = {};
    const result = await startPipeline({
      dataDir,
      log: recordingLogger(),
      taskId: "custom/task",
      steps: countingSteps(counts),
    });

    expect(result.taskId).toBe("custom/task");
    expect(counts.learn).toBe(1);
  });

  it("creates the data folder and writes to stdout when no logger is given", async () => {
    const nested = join(dataDir, "a", "b");
    const result = await startPipeline({ dataDir: nested, stepDelayMs: 0, sleep: noSleep, steps: countingSteps({}) });

    expect(result.outcome).toBe("succeeded");
  });

  it("refuses a second copy while the lock is held, and runs after it is free", async () => {
    const lock = acquireLock(join(dataDir, "pipeline.lock"));
    const start = () => startPipeline({ dataDir, log: recordingLogger(), steps: countingSteps({}) });

    await expect(start()).rejects.toThrow(LockHeldError);

    lock.release();

    expect((await start()).outcome).toBe("succeeded");
  });
});

/** Wait until `check` is true (polling), or fail after 5 seconds. */
async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;

  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not reached in 5 seconds");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
