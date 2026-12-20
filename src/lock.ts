/** Lock file that allows only one running copy of the pipeline. */

import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";

export interface LockOwner {
  readonly pid: number;
  readonly startTicks: string | null;
}

/** Error thrown when another live copy holds the lock. */
export class LockHeldError extends Error {
  readonly owner: LockOwner;

  constructor(
    path: string,
    owner: LockOwner,
  ) {
    super(`another copy is already running (pid ${owner.pid}, lock file ${path})`);

    this.name = "LockHeldError";
    this.owner = owner;
  }
}

export interface PipelineLock {
  readonly path: string;
  readonly tookOverStale: LockOwner | null;
  release(): void;
}

/** Returns the process start time from /proc, or null when it is not available. */
export function processStartTicks(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fieldsAfterCommandName = stat.slice(stat.lastIndexOf(")") + 2).split(" ");

    return fieldsAfterCommandName[19] ?? null;
  } catch {
    return null;
  }
}

/** Tells if a process with this id exists, even when it belongs to another user. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Reads the owner from the lock file text, or returns null when it is not valid. */
function parseOwner(text: string): LockOwner | null {
  try {
    const value: unknown = JSON.parse(text);

    if (typeof value !== "object" || value === null) {
      return null;
    }

    const { pid, startTicks } = value as Record<string, unknown>;

    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      return null;
    }

    return { pid, startTicks: typeof startTicks === "string" ? startTicks : null };
  } catch {
    return null;
  }
}

/** Tells if the lock owner is still running, and assumes yes when it cannot be sure. */
function ownerIsRunning(owner: LockOwner): boolean {
  if (owner.pid === process.pid) {
    return false;
  }

  if (!isAlive(owner.pid)) {
    return false;
  }

  if (owner.startTicks === null) {
    return true;
  }

  const current = processStartTicks(owner.pid);

  return current === null || current === owner.startTicks;
}

/** Returns the lock owner, null when the file is not readable, or undefined when it is missing. */
function readOwner(path: string): LockOwner | null | undefined {
  try {
    return parseOwner(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }

    throw error;
  }
}

/** Deletes the file, and does nothing when it is already gone. */
function removeIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

/** Takes the lock, replacing one left by a dead process, or throws `LockHeldError`. */
export function acquireLock(path: string): PipelineLock {
  const self: LockOwner = { pid: process.pid, startTicks: processStartTicks(process.pid) };
  let tookOverStale: LockOwner | null = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = openSync(path, "wx");

      try {
        writeSync(fd, JSON.stringify(self));
      } finally {
        closeSync(fd);
      }

      let released = false;
      const releaseOnExit = (): void => lock.release();

      const lock: PipelineLock = {
        path,
        tookOverStale,
        release() {
          if (released) {
            return;
          }

          released = true;
          process.off("exit", releaseOnExit);
          const current = readOwner(path);

          if (current && current.pid === self.pid) {
            removeIfPresent(path);
          }
        },
      };

      process.on("exit", releaseOnExit);

      return lock;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }

    const owner = readOwner(path);

    if (owner === undefined) {
      continue;
    }

    if (owner !== null && ownerIsRunning(owner)) {
      throw new LockHeldError(path, owner);
    }

    tookOverStale = owner ?? { pid: 0, startTicks: null };
    removeIfPresent(path);
  }

  throw new Error(`could not take the lock file ${path}`);
}
