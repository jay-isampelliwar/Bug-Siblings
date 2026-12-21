import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sandboxed } from "../../src/tools/sandbox.ts";

const hasBubblewrap = spawnSync("bwrap", ["--version"]).status === 0;

let dir: string;
let repo: string;

beforeEach(() => {
  dir = mkdtempSync(join(homedir(), "bs-sandbox-"));
  repo = join(dir, "repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(dir, "private"));
  writeFileSync(join(dir, ".env"), "KEY=secret\n");
  writeFileSync(join(dir, "private/note.txt"), "secret\n");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs a shell script in the sandbox and returns its output. */
function run(script: string): string {
  const hidden = [join(dir, ".env"), join(dir, "private"), join(dir, "missing")];
  const [command = "", ...args] = sandboxed(["sh", "-c", script], repo, { writableRepo: repo, hidden });

  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

describe.skipIf(!hasBubblewrap)("sandboxed", () => {
  it("hides secrets and the details of other processes", () => {
    expect(run("cat ../.env ../private/note.txt /proc/*/environ || echo hidden")).toBe("hidden");
  });

  it("lets the code change the repository, but not its git folder or our files", () => {
    expect(run("echo x > new.py && echo yes")).toBe("yes");
    expect(run("echo x > .git/config || echo no")).toBe("no");
    expect(run("echo x > ../judge.ts || echo no")).toBe("no");
  });

  it("stops code that takes more than 3 GB of memory", () => {
    const script = "try { Buffer.alloc(4 * 1024 ** 3); console.log('took 4 GB') } catch { console.log('refused') }";

    expect(run(`"${process.execPath}" -e "${script}"`)).toBe("refused");
  });

  it("has no internet", () => {
    const script = `require("net").connect(443, "1.1.1.1").on("error", (error) => console.log(error.code))`;

    expect(run(`"${process.execPath}" -e '${script}'`)).toBe("ENETUNREACH");
  });
});
