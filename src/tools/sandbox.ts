/** Bubblewrap sandbox for code that we do not trust, such as a fix or a test written by AI. */

import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MEMORY_LIMIT_KB = 3_000_000;

export interface Sandbox {
  readonly writableRepo: string;
  readonly hidden: readonly string[];
}

/** Returns the arguments that cover one path with an empty file or folder, or none when it does not exist. */
function hide(path: string): string[] {
  if (!existsSync(path)) {
    return [];
  }

  return statSync(path).isDirectory() ? ["--tmpfs", path] : ["--ro-bind", "/dev/null", path];
}

/** Returns the command that runs another one without internet and with 3 GB of memory, where only the repository and /tmp can change. */
export function sandboxed(
  command: readonly string[],
  cwd: string,
  sandbox: Sandbox,
): string[] {
  const { writableRepo, hidden } = sandbox;
  const gitDir = join(writableRepo, ".git");

  return [
    "bwrap",
    "--die-with-parent",
    "--unshare-net",
    "--unshare-pid",
    "--unshare-ipc",
    ...["--ro-bind", "/", "/"],
    ...["--dev", "/dev"],
    ...["--tmpfs", "/proc"],
    ...["--bind", tmpdir(), tmpdir()],
    ...["--bind", writableRepo, writableRepo],
    ...["--ro-bind", gitDir, gitDir],
    ...hidden.flatMap(hide),
    ...["--chdir", cwd],
    ...["sh", "-c", `ulimit -v ${MEMORY_LIMIT_KB} && exec "$@"`, "sh"],
    ...command,
  ];
}
