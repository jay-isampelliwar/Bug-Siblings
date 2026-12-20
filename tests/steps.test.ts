import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { targetSettings } from "../src/index.ts";
import { createLogger } from "../src/log.ts";
import { runPipeline, type PipelineResult } from "../src/pipeline.ts";
import { createSteps, stopReason } from "../src/steps.ts";

const PASSES = "exit 0";
const SHOWS_BUG = `cat > "$report" <<'XML'\n<failure message="Failed: DID NOT RAISE">x</failure>\nXML\nexit 1`;
const BROKEN = "echo 'no such file'; exit 4";

let dir: string;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-steps-"));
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

/** Runs all steps with chosen answers for the old code and for the latest release. */
function runWith(
  onTarget: string,
  onLatest: string,
): Promise<PipelineResult> {
  const log = createLogger({ out: (line) => lines.push(line) });

  const steps = createSteps({
    log,
    targetDir: dir,
    targetPython: fakePython("target", onTarget),
    latestPython: fakePython("latest", onLatest),
    proof: join(dir, "test_x.py"),
    timeoutMs: 5000,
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
