import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, LockHeldError, processStartTicks } from "../src/lock.ts";

let dir: string;
let lockPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-lock-"));
  lockPath = join(dir, "pipeline.lock");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A pid that is certainly dead: a child that has already exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);

  return child.pid;
}

describe("acquireLock", () => {
  it("writes our pid and removes the file on release", () => {
    const lock = acquireLock(lockPath);

    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
    expect(lock.tookOverStale).toBeNull();
    lock.release();

    expect(existsSync(lockPath)).toBe(false);
    lock.release();
  });

  it("refuses to start while a live process holds the lock", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);

    try {
      const pid = child.pid as number;
      writeFileSync(lockPath, JSON.stringify({ pid, startTicks: processStartTicks(pid) }));

      expect(() => acquireLock(lockPath)).toThrow(LockHeldError);
      expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(pid);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("treats a live pid with another start time as a reused pid and takes over", () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);

    try {
      const pid = child.pid as number;

      if (processStartTicks(pid) === null) return;
      writeFileSync(lockPath, JSON.stringify({ pid, startTicks: "1" }));
      const lock = acquireLock(lockPath);

      expect(lock.tookOverStale?.pid).toBe(pid);
      lock.release();
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("assumes a live owner without a start time is still running", () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);

    try {
      writeFileSync(lockPath, JSON.stringify({ pid: child.pid, startTicks: null }));

      expect(() => acquireLock(lockPath)).toThrow(/already running/);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("takes over a lock left by a process that died (SIGKILL)", () => {
    const pid = deadPid();
    writeFileSync(lockPath, JSON.stringify({ pid, startTicks: "123" }));
    const lock = acquireLock(lockPath);

    expect(lock.tookOverStale?.pid).toBe(pid);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
    lock.release();
  });

  it("takes over a lock naming our own pid that we do not hold", () => {
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startTicks: null }));
    const lock = acquireLock(lockPath);

    expect(lock.tookOverStale?.pid).toBe(process.pid);
    lock.release();
  });

  it.each([
    ["not json", "{oops"],
    ["empty", ""],
    ["a number", "7"],
    ["null", "null"],
    ["a bad pid", JSON.stringify({ pid: -4 })],
    ["a pid that is not a number", JSON.stringify({ pid: "12" })],
  ])("takes over an unreadable lock file (%s)", (_name, content) => {
    writeFileSync(lockPath, content);
    const lock = acquireLock(lockPath);

    expect(lock.tookOverStale).toEqual({ pid: 0, startTicks: null });
    lock.release();
  });

  it("does not remove a lock that another copy has taken since", () => {
    const lock = acquireLock(lockPath);
    writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, startTicks: null }));
    lock.release();

    expect(existsSync(lockPath)).toBe(true);
  });

  it("does not fail when the lock file is already gone on release", () => {
    const lock = acquireLock(lockPath);
    rmSync(lockPath);

    expect(() => lock.release()).not.toThrow();
  });

  it("propagates errors other than 'file exists'", () => {
    expect(() => acquireLock(join(dir, "missing-folder", "pipeline.lock"))).toThrow(/ENOENT/);
  });
});

describe("processStartTicks", () => {
  it("returns a value for this process and null for a missing one", () => {
    if (!existsSync("/proc/self/stat")) return;

    expect(processStartTicks(process.pid)).toMatch(/^\d+$/);
    expect(processStartTicks(deadPid())).toBeNull();
  });
});
