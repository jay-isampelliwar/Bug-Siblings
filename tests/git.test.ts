import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertOwnRepository, changedFiles, commitAll, commitId, startCleanBranch } from "../src/tools/git.ts";

let repo: string;
let base: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "bs-git-"));
  execFileSync("git", ["init", "--quiet", "--initial-branch=night", repo]);
  writeFileSync(join(repo, "filters.py"), "old\n");
  base = commitAll(repo, "Start");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("startCleanBranch", () => {
  it("drops edits and new files, and gives the same result when run twice", () => {
    startCleanBranch(repo, "fix/ascii85", base);
    writeFileSync(join(repo, "filters.py"), "half written\n");
    writeFileSync(join(repo, "leftover.py"), "x\n");
    startCleanBranch(repo, "fix/ascii85", base);
    startCleanBranch(repo, "fix/ascii85", base);

    expect(readFileSync(join(repo, "filters.py"), "utf8")).toBe("old\n");
    expect(changedFiles(repo, base)).toEqual([]);
    expect(commitId(repo)).toBe(base);
  });

  it("drops a commit left by a cut try", () => {
    startCleanBranch(repo, "fix/ascii85", base);
    writeFileSync(join(repo, "filters.py"), "wrong fix\n");
    commitAll(repo, "Wrong fix");
    startCleanBranch(repo, "fix/ascii85", base);

    expect(commitId(repo)).toBe(base);
  });
});

describe("commitAll", () => {
  it("commits once and does nothing the second time", () => {
    writeFileSync(join(repo, "filters.py"), "new\n");
    const first = commitAll(repo, "Limit the output");
    const second = commitAll(repo, "Limit the output");

    expect(first).not.toBe(base);
    expect(second).toBe(first);
  });
});

describe("changedFiles", () => {
  it("lists edited, new and committed files", () => {
    writeFileSync(join(repo, "filters.py"), "new\n");
    commitAll(repo, "Edit");
    writeFileSync(join(repo, "test_new.py"), "x\n");

    expect(changedFiles(repo, base)).toEqual(["filters.py", "test_new.py"]);
  });
});

describe("assertOwnRepository", () => {
  it("refuses a plain folder inside another repository, so its files stay safe", () => {
    const inner = join(repo, "work");
    mkdirSync(inner);
    writeFileSync(join(repo, "filters.py"), "unsaved work\n");

    expect(() => startCleanBranch(inner, "fix/ascii85", base)).toThrow(/not a git repository of its own/);
    expect(() => assertOwnRepository(repo)).not.toThrow();
    expect(readFileSync(join(repo, "filters.py"), "utf8")).toBe("unsaved work\n");
  });
});
