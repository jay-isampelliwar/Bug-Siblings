import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, nonNegativeInt } from "../src/index.ts";
import { processStartTicks } from "../src/lock.ts";

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "bs-main-"));
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("main", () => {
  it("runs the task, writes the log file and exits 0", async () => {
    const code = await main({ BUG_SIBLINGS_DATA_DIR: dataDir, BUG_SIBLINGS_STEP_DELAY_MS: "0" });

    expect(code).toBe(0);
    const log = readFileSync(join(dataDir, "pipeline.log"), "utf8");

    expect(log).toMatch(/event=run_end outcome=succeeded/);
    expect(existsSync(join(dataDir, "pipeline.lock"))).toBe(false);
  });

  it("honours a custom log file and task id", async () => {
    const logFile = join(dataDir, "custom.log");
    const code = await main({
      BUG_SIBLINGS_DATA_DIR: dataDir,
      BUG_SIBLINGS_LOG_FILE: logFile,
      BUG_SIBLINGS_TASK_ID: "commit-1/x",
      BUG_SIBLINGS_STEP_DELAY_MS: "0",
    });

    expect(code).toBe(0);
    expect(readFileSync(logFile, "utf8")).toMatch(/task=commit-1\/x/);
  });

  it.each([
    ["0", 0],
    ["250", 250],
    [undefined, 5000],
    ["", 5000],
    ["  ", 5000],
    ["soon", 5000],
    ["-1", 5000],
    ["1.5", 5000],
  ])("reads the step delay %j as %j (5000 is the fallback)", (value, expected) => {
    expect(nonNegativeInt(value, 5000)).toBe(expected);
  });

  it("exits 2 when another copy is running", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);

    try {
      const pid = child.pid as number;
      writeFileSync(join(dataDir, "pipeline.lock"), JSON.stringify({ pid, startTicks: processStartTicks(pid) }));
      const code = await main({ BUG_SIBLINGS_DATA_DIR: dataDir, BUG_SIBLINGS_STEP_DELAY_MS: "0" });

      expect(code).toBe(2);
      expect(readFileSync(join(dataDir, "pipeline.log"), "utf8")).toMatch(/event=already_running/);
    } finally {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGKILL");
      await exited;
    }
  });

  it("rethrows errors that are not a held lock", async () => {
    const blocker = join(dataDir, "blocker");
    writeFileSync(blocker, "x");

    await expect(
      main({ BUG_SIBLINGS_DATA_DIR: join(blocker, "sub"), BUG_SIBLINGS_LOG_FILE: join(dataDir, "x.log") }),
    ).rejects.toThrow();
  });
});
