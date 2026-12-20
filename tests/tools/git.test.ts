import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyPatch,
  assertOwnRepository,
  changedFiles,
  checkoutClean,
  commitAll,
  commitId,
  fileAt,
  filesOfCommit,
  linesChangedBy,
  startCleanBranch,
} from "../../src/tools/git.ts";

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

describe("checkoutClean", () => {
  it("brings back the old files after a fix was committed on a branch", () => {
    startCleanBranch(repo, "fix/ascii85", base);
    writeFileSync(join(repo, "filters.py"), "new\n");
    const fixed = commitAll(repo, "Fix");
    checkoutClean(repo, "night");

    expect(readFileSync(join(repo, "filters.py"), "utf8")).toBe("old\n");
    expect(commitId(repo, "fix/ascii85")).toBe(fixed);
  });
});

describe("applyPatch", () => {
  const patchFor = (path: string, before: string): string =>
    `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${before}\n+new\n`;

  it("changes the file when the patch fits", () => {
    applyPatch(repo, patchFor("filters.py", "old"));

    expect(readFileSync(join(repo, "filters.py"), "utf8")).toBe("new\n");
  });

  it("refuses a patch that does not fit", () => {
    expect(() => applyPatch(repo, patchFor("filters.py", "other"))).toThrow(/patch does not apply/);
    expect(changedFiles(repo, base)).toEqual([]);
  });

  it("refuses a patch that changes a file outside the repository", () => {
    const outside = `${repo}-outside.py`;
    writeFileSync(outside, "old\n");

    try {
      expect(() => applyPatch(repo, patchFor(`../${basename(outside)}`, "old"))).toThrow(/invalid path/);
      expect(readFileSync(outside, "utf8")).toBe("old\n");
    } finally {
      rmSync(outside);
    }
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

describe("reading an old commit", () => {
  it("gives its files, its changed lines and the content at that time", () => {
    writeFileSync(join(repo, "filters.py"), "a\nb\nc\nd\n");
    commitAll(repo, "Longer");
    writeFileSync(join(repo, "filters.py"), "a\nB\nc\nd\ne\nf\n");
    const fix = commitAll(repo, "Fix");
    writeFileSync(join(repo, "filters.py"), "later\n");
    commitAll(repo, "Later");

    expect(filesOfCommit(repo, fix)).toEqual(["filters.py"]);
    expect(linesChangedBy(repo, fix, "filters.py")).toEqual([2, 5, 6]);
    expect(fileAt(repo, fix, "filters.py")).toBe("a\nB\nc\nd\ne\nf\n");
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
