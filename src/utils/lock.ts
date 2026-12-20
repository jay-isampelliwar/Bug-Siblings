/** Lock that allows only one running copy of the pipeline, freed by the system even after SIGKILL. */

import { appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SQLITE_BUSY = 5;
const LOCK_WAIT_MS = 500;
const heldDatabases = new Set<DatabaseSync>();

/** Error thrown when another live copy holds the lock. */
export class LockHeldError extends Error {
  constructor(path: string) {
    super(`another copy is already running (lock file ${path})`);

    this.name = "LockHeldError";
  }
}

export interface PipelineLock {
  readonly path: string;
  release(): void;
}

/** Tells if SQLite refused because another copy holds the lock. */
function isBusy(error: unknown): boolean {
  return (error as { errcode?: number }).errcode === SQLITE_BUSY;
}

/** Takes the lock and holds it until release or process end, or throws `LockHeldError`. */
export function acquireLock(path: string): PipelineLock {
  appendFileSync(path, "");
  const database = new DatabaseSync(path, { timeout: LOCK_WAIT_MS });

  try {
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    database.close();

    throw isBusy(error) ? new LockHeldError(path) : error;
  }

  heldDatabases.add(database);

  return {
    path,
    release() {
      if (heldDatabases.delete(database)) {
        database.close();
      }
    },
  };
}
