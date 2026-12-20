import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitAll, startCleanBranch } from "../../src/tools/git.ts";
import { judgeFix, type Verdict } from "../../src/tools/judge.ts";

const FAKE_PYTHON = `#!/bin/sh
for arg in "$@"; do
  case "$arg" in
    --junitxml=*) report="\${arg#--junitxml=}";;
    proof.py) word=limit;;
    tests) word=works;;
  esac
done
grep -q "$word" pypdf/filters.py && exit 0
echo "<failure message=\\"no $word\\">x</failure>" > "$report"
exit 1
`;

let dir: string;
let repo: string;
let base: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-judge-"));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "--quiet", "--initial-branch=night", repo]);
  writeFiles({ "pypdf/filters.py": "works\n", "tests/test_old.py": "old\n" });
  base = commitAll(repo, "Start");
  writeFileSync(join(dir, "python"), FAKE_PYTHON);
  chmodSync(join(dir, "python"), 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes files in the repository by path. */
function writeFiles(files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
}

/** Commits the files as a fix, goes back to the old code, and asks for the verdict. */
function judge(files: Readonly<Record<string, string>>): Promise<Verdict> {
  startCleanBranch(repo, "fix/x", base);
  writeFiles({ ...files, "tests/test_new.py": "proof\n" });
  const commit = commitAll(repo, "Fix");
  startCleanBranch(repo, "other", base);

  return judgeFix({
    repoDir: repo,
    base,
    commit,
    sourceDir: "pypdf",
    addedTest: "tests/test_new.py",
    python: join(dir, "python"),
    proof: "proof.py",
    proofTimeoutMs: 5000,
    oldTests: ["tests"],
    oldTestsTimeoutMs: 5000,
  });
}

describe("judgeFix", () => {
  it("accepts a fix that passes the new test and all old tests", async () => {
    expect(await judge({ "pypdf/filters.py": "works limit\n" })).toEqual({ accepted: true, failedCheck: null, reason: "", output: "" });
  });

  it("refuses a fix that does not pass the new test", async () => {
    expect(await judge({ "pypdf/filters.py": "works same\n" })).toMatchObject({
      accepted: false,
      failedCheck: "new_test",
      reason: "failed: no limit",
    });
  });

  it("refuses a fix that breaks an old test", async () => {
    expect(await judge({ "pypdf/filters.py": "limit\n" })).toMatchObject({
      accepted: false,
      failedCheck: "old_tests",
      reason: "failed: no works",
    });
  });

  it("refuses a fix that edits an old test or any other file", async () => {
    const verdict = await judge({ "pypdf/filters.py": "works limit\n", "tests/test_old.py": "", "pypdf_extra.py": "" });

    expect(verdict).toMatchObject({ accepted: false, failedCheck: "changed_files" });
    expect(verdict.reason).toContain("pypdf_extra.py, tests/test_old.py");
  });

  it("refuses when only the new test was added", async () => {
    expect(await judge({})).toMatchObject({ accepted: false, failedCheck: "fix_exists" });
  });
});
