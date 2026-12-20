import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PIPELINE_STEP_IDS } from "../../src/pipeline/fake-steps.ts";
import { startPipeline } from "../../src/pipeline/start.ts";
import { acquireLock, LockHeldError } from "../../src/utils/lock.ts";
import { countingSteps, noSleep, recordingLogger, TASK } from "../helpers/pipeline.ts";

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
