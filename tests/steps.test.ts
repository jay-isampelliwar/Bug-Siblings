import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { patchFileFixer } from "../src/fix/fixer.ts";
import { stopReason } from "../src/fix/results.ts";
import { createSteps } from "../src/fix/steps.ts";
import { fixBranch } from "../src/fix/try-steps.ts";
import type { Fixer, FixRequest } from "../src/fix/types.ts";
import { runPipeline, type PipelineResult } from "../src/pipeline/run.ts";
import { targetSettings } from "../src/settings.ts";
import { checkoutClean, commitAll, commitId } from "../src/tools/git.ts";
import { createLogger } from "../src/utils/log.ts";

const PASSES = "exit 0";
const SHOWS_BUG = `cat > "$report" <<'XML'\n<failure message="Failed: DID NOT RAISE">x</failure>\nXML\nexit 1`;
const BROKEN = "echo 'no such file'; exit 4";
const PASSES_WHEN_FIXED = `grep -q limit pypdf/filters.py && exit 0\n${SHOWS_BUG}`;
const GOOD_PATCH = "--- a/pypdf/filters.py\n+++ b/pypdf/filters.py\n@@ -1 +1 @@\n-old\n+limit\n";
const BAD_PATCH = GOOD_PATCH.replace("+limit", "+other");

let dir: string;
let repo: string;
let base: string;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-steps-"));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "--quiet", "--initial-branch=night", repo]);
  mkdirSync(join(repo, "pypdf"));
  mkdirSync(join(repo, "tests"));
  writeFileSync(join(repo, "pypdf/filters.py"), "old\n");
  writeFileSync(join(repo, "tests/test_old.py"), "old\n");
  base = commitAll(repo, "Start");
  writeFileSync(join(dir, "test_x.py"), "proof\n");
  lines = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes a small program that acts as Python and returns its path. */
function fakePython(
  name: string,
  script: string,
): string {
  const path = join(dir, name);
  const findReport = 'for arg in "$@"; do case "$arg" in --junitxml=*) report="${arg#--junitxml=}";; esac; done';
  writeFileSync(path, `#!/bin/sh\n${findReport}\n${script}\n`);
  chmodSync(path, 0o755);

  return path;
}

/** Creates a fixer that gives one ready patch in each try, and keeps the requests it got. */
function fixerWith(...patches: readonly string[]): Fixer & { readonly requests: FixRequest[] } {
  const requests: FixRequest[] = [];

  return {
    maxTries: patches.length,
    requests,
    makeFix: async (request) => {
      requests.push(request);

      return { patch: patches[request.earlierTries.length] ?? "", problem: "", model: "fake", costUsd: 0 };
    },
  };
}

/** Runs all steps with chosen answers for the old code and the latest release. */
function runWith(
  onTarget: string,
  onLatest: string,
  fixer: Fixer = fixerWith(""),
): Promise<PipelineResult> {
  const log = createLogger({ out: (line) => lines.push(line) });

  const steps = createSteps({
    log,
    taskId: "commit-1/x",
    targetDir: repo,
    baseRef: "night",
    sourceDir: "pypdf",
    targetPython: fakePython("target", onTarget),
    latestPython: fakePython("latest", onLatest),
    proof: join(dir, "test_x.py"),
    timeoutMs: 5000,
    oldTests: ["tests"],
    oldTestsTimeoutMs: 5000,
    fixer,
    delayMs: 0,
  });

  return runPipeline({
    taskId: "commit-1/x",
    journal: new InMemoryOmegaDurableTaskJournalStore(),
    steps,
    log,
    maxAttempts: 1,
  });
}

describe("createSteps", () => {
  it("continues to the fix when the bug is proved and already fixed in the latest release", async () => {
    expect((await runWith(SHOWS_BUG, PASSES)).outcome).toBe("succeeded");
    expect(lines.join("\n")).toMatch(/step=prove proved=true outcome=failed/);
    expect(lines.join("\n")).toMatch(/step=safety_check decision=continue/);
    expect(lines.join("\n")).toMatch(/event=step_run step=fix/);
  });

  it("stops before the fix when the bug is still open in the latest release", async () => {
    expect((await runWith(SHOWS_BUG, SHOWS_BUG)).outcome).toBe("succeeded");
    expect(lines.join("\n")).toMatch(/event=step_not_needed step=fix reason=held_for_private_report/);
    expect(lines.join("\n")).not.toMatch(/event=step_run step=(fix|open_pr)/);
  });

  it("stops when the test does not show a bug, without checking the latest release", async () => {
    expect((await runWith(PASSES, BROKEN)).outcome).toBe("succeeded");
    expect(lines.join("\n")).toMatch(/event=step_not_needed step=safety_check reason=not_proved/);
    expect(lines.join("\n")).not.toMatch(/event=step_run step=fix/);
  });

  it("fails the try when the test itself is broken", async () => {
    expect((await runWith(BROKEN, PASSES)).outcome).toBe("failed");
    expect(lines.join("\n")).toMatch(/event=step_failed step=prove error="the proof test is broken: no such file"/);
  });
});

describe("fix, open_pr and judge", () => {
  it("saves the fix with the new test on its own branch, and accepts it", async () => {
    await runWith(PASSES_WHEN_FIXED, PASSES, fixerWith(GOOD_PATCH));

    expect(lines.join("\n")).toMatch(/step=open_pr .*files="pypdf\/filters.py,tests\/test_x.py/);
    expect(lines.join("\n")).toMatch(/step=judge accepted=true failed_check=none/);
    expect(commitId(repo, "fix/commit-1-x^")).toBe(base);
    expect(commitId(repo, "night")).toBe(base);

    checkoutClean(repo, "fix/commit-1-x");
    expect(readFileSync(join(repo, "pypdf/filters.py"), "utf8")).toBe("limit\n");
    expect(readFileSync(join(repo, "tests/test_x.py"), "utf8")).toBe("proof\n");
  });

  it("refuses a fix that does not remove the bug", async () => {
    await runWith(PASSES_WHEN_FIXED, PASSES, fixerWith(BAD_PATCH));

    expect(lines.join("\n")).toMatch(/step=judge accepted=false failed_check=new_test/);
  });

  it("makes no commit and refuses when there is no patch", async () => {
    await runWith(PASSES_WHEN_FIXED, PASSES);

    expect(lines.join("\n")).toMatch(/event=step_not_needed step=open_pr reason=no_patch/);
    expect(lines.join("\n")).toMatch(/step=judge accepted=false failed_check=fix_exists/);
    expect(() => commitId(repo, "fix/commit-1-x")).toThrow();
  });

  it("proves the bug on the old code again, even when an earlier fix is still in the folder", async () => {
    await runWith(PASSES_WHEN_FIXED, PASSES, fixerWith(GOOD_PATCH));
    expect(existsSync(join(repo, "tests/test_x.py"))).toBe(true);
    lines = [];
    await runWith(PASSES_WHEN_FIXED, PASSES, fixerWith(GOOD_PATCH));

    expect(lines.join("\n")).toMatch(/step=prove proved=true/);
    expect(lines.join("\n")).toMatch(/step=judge accepted=true/);
  });
});

describe("more tries", () => {
  it("gives the reason of the refused fix to the next try, and stops after an accepted one", async () => {
    const fixer = fixerWith(BAD_PATCH, GOOD_PATCH, BAD_PATCH);
    await runWith(PASSES_WHEN_FIXED, PASSES, fixer);

    expect(fixer.requests.map((request) => request.earlierTries)).toEqual([
      [],
      [{ patch: BAD_PATCH, reason: "failed: Failed: DID NOT RAISE", output: "" }],
    ]);

    expect(lines.join("\n")).toMatch(/step=judge accepted=false/);
    expect(lines.join("\n")).toMatch(/step=judge_2 accepted=true/);
    expect(lines.join("\n")).toMatch(/event=step_not_needed step=fix_3 reason=already_accepted/);
    expect(lines.join("\n")).toMatch(/event=step_run step=learn/);

    checkoutClean(repo, "fix/commit-1-x");
    expect(readFileSync(join(repo, "pypdf/filters.py"), "utf8")).toBe("limit\n");
  });

  it("ends with a refused verdict when no try was good", async () => {
    const result = await runWith(PASSES_WHEN_FIXED, PASSES, fixerWith(BAD_PATCH, ""));

    expect(result.outcome).toBe("succeeded");
    expect(lines.join("\n")).not.toMatch(/accepted=true/);
    expect(lines.join("\n")).toMatch(/step=judge_2 accepted=false failed_check=fix_exists/);
  });

  it("refuses a ready patch that does not fit, without running the task again", async () => {
    const patchFile = join(dir, "fix.patch");
    writeFileSync(patchFile, GOOD_PATCH.replace("-old", "-other"));
    const result = await runWith(PASSES_WHEN_FIXED, PASSES, patchFileFixer(patchFile, repo, "night"));

    expect(result.outcome).toBe("succeeded");
    expect(lines.join("\n")).toMatch(/step=judge accepted=false failed_check=fix_exists reason="the patch does not fit/);
  });
});

describe("fixBranch", () => {
  it("makes one flat name, so two tasks can not block each other", () => {
    expect(fixBranch("commit-1/x")).toBe("fix/commit-1-x");
  });
});

describe("stopReason", () => {
  it("holds the task when the safety check gave no clear answer", () => {
    expect(stopReason({ prove: { proved: true } })).toBe("held_for_private_report");
    expect(stopReason({})).toBe("not_proved");
  });
});

describe("targetSettings", () => {
  it("is empty without a target, and has full paths with one", () => {
    expect(targetSettings({})).toBeNull();
    expect(targetSettings({ TARGET_REPO_DIR: "/repo", HOME: "/home/dev" })).toMatchObject({
      targetDir: "/repo",
      targetPython: "/home/dev/pypdf-venv/bin/python",
      latestPython: "/home/dev/pypdf-latest-venv/bin/python",
    });
  });
});
