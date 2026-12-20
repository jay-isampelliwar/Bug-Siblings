import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PIPELINE_STEP_IDS } from "../src/pipeline.ts";

const ENTRY = join(import.meta.dirname, "..", "src", "index.ts");
const TASK = "commit-e51d0780/ASCII85Decode";

interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

let dataDir: string;
let logFile: string;
const children: ChildProcess[] = [];

/** Start `node src/index.ts` as its own process, with the real 5 second steps. */
function startCopy(): { child: ChildProcess; exited: Promise<Exit> } {
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, BUG_SIBLINGS_DATA_DIR: dataDir, BUG_SIBLINGS_LOG_FILE: logFile },
    stdio: "ignore",
  });
  children.push(child);
  const exited = new Promise<Exit>((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal })),
  );

  return { child, exited };
}

function readLog(): string {
  return existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
}

function countLines(pattern: RegExp): number {
  return readLog()
    .split("\n")
    .filter((line) => pattern.test(line)).length;
}

async function waitForLog(pattern: RegExp, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (!pattern.test(readLog())) {
    if (Date.now() > deadline) throw new Error(`log line ${pattern} not seen in ${timeoutMs} ms:\n${readLog()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "bs-sigkill-"));
  logFile = join(dataDir, "pipeline.log");
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  rmSync(dataDir, { recursive: true, force: true });
});

describe("pull the plug: SIGKILL during `fix`, then start again", () => {
  it("runs `prove` once and finishes every step", { timeout: 120_000 }, async () => {
    const first = startCopy();
    await waitForLog(/event=step_run step=fix /, 30_000);

    expect(countLines(/event=step_done step=prove /)).toBe(1);
    expect(countLines(/event=step_done step=safety_check /)).toBe(1);
    expect(countLines(/event=step_done step=fix /)).toBe(0);

    const refused = await startCopy().exited;

    expect(refused.code).toBe(2);
    expect(readLog()).toMatch(/event=already_running/);

    first.child.kill("SIGKILL");
    const killed = await first.exited;

    expect(killed.signal).toBe("SIGKILL");
    expect(readLog()).not.toMatch(/event=run_end/);
    expect(existsSync(join(dataDir, "pipeline.lock"))).toBe(true);

    const second = await startCopy().exited;

    expect(second).toEqual({ code: 0, signal: null });

    const log = readLog();

    expect(log).toMatch(/event=stale_lock_removed/);
    expect(log).toMatch(/event=recovery_plan .*unsafe_started=fix/);
    expect(log).toMatch(/event=takeover .*steps=fix/);
    expect(log).toMatch(/event=run_end outcome=succeeded/);

    expect(countLines(/event=step_run step=prove /)).toBe(1);
    expect(countLines(/event=step_run step=safety_check /)).toBe(1);
    expect(countLines(/event=step_run step=fix /)).toBe(2);
    expect(countLines(/event=step_skipped step=prove /)).toBe(1);
    expect(countLines(/event=step_skipped step=safety_check /)).toBe(1);

    for (const step of PIPELINE_STEP_IDS) {
      expect(countLines(new RegExp(`event=step_done step=${step} `))).toBe(1);
    }

    expect(existsSync(join(dataDir, "pipeline.lock"))).toBe(false);

    const journal = await SqliteOmegaDurableTaskJournalStore.open(join(dataDir, "journal.sqlite"));

    try {
      const records = await journal.list({ taskId: TASK });

      expect(records.map((record) => [record.epochId, record.stepId, record.status])).toEqual(
        PIPELINE_STEP_IDS.map((step) => ["attempt-1", step, "succeeded"]),
      );
    } finally {
      journal.close();
    }
  });
});
