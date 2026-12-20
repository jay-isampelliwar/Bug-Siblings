import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, LockHeldError } from "../../src/utils/lock.ts";

const LOCK_MODULE = join(import.meta.dirname, "..", "..", "src", "utils", "lock.ts");
const CONTENDER = `
  import { acquireLock } from ${JSON.stringify(LOCK_MODULE)};
  const [lockPath, startAt] = process.argv.slice(1);
  while (Date.now() < Number(startAt));
  try {
    acquireLock(lockPath);
    console.log("won");
    setTimeout(() => {}, 30_000);
  } catch (error) {
    console.log(error.name);
  }
`;

let dir: string;
let lockPath: string;
const children: ChildProcess[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-lock-"));
  lockPath = join(dir, "pipeline.lock");
});

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");

  rmSync(dir, { recursive: true, force: true });
});

/** Starts another process that tries to take the lock and keeps it when it wins. */
function startContender(startAt = 0): { child: ChildProcess; answer: Promise<string> } {
  const child = spawn(process.execPath, ["--input-type=module", "-e", CONTENDER, lockPath, String(startAt)]);
  const answer = new Promise<string>((resolve) => child.stdout.once("data", (data) => resolve(String(data).trim())));
  children.push(child);

  return { child, answer };
}

describe("acquireLock", () => {
  it("can be taken again after release, and a second release is harmless", () => {
    const lock = acquireLock(lockPath);
    lock.release();
    lock.release();

    expect(() => acquireLock(lockPath).release()).not.toThrow();
  });

  it("refuses to start while another process holds the lock", async () => {
    expect(await startContender().answer).toBe("won");
    expect(() => acquireLock(lockPath)).toThrow(LockHeldError);
  });

  it("is free again after the owner is killed with SIGKILL", async () => {
    const { child, answer } = startContender();

    expect(await answer).toBe("won");

    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;

    expect(() => acquireLock(lockPath).release()).not.toThrow();
  });

  it("lets exactly one win when six copies start together", { timeout: 30_000 }, async () => {
    const startAt = Date.now() + 1500;
    const answers = await Promise.all(Array.from({ length: 6 }, () => startContender(startAt).answer));

    expect(answers.filter((answer) => answer === "won")).toHaveLength(1);
    expect(answers.filter((answer) => answer === "LockHeldError")).toHaveLength(5);
  });

  it("propagates errors other than a held lock", () => {
    writeFileSync(lockPath, "this is not a lock file, it is some other text".repeat(40));

    expect(() => acquireLock(lockPath)).toThrow(/not a database/);
    expect(() => acquireLock(join(dir, "missing-folder", "pipeline.lock"))).toThrow(/ENOENT/);
  });
});
