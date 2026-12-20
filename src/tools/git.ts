/** Git actions on the target repository, each safe to run twice. */

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

const BOT_IDENTITY = ["-c", "user.name=Bug Siblings", "-c", "user.email=bug-siblings@localhost"];

/** Runs one git command in the folder, with an optional input text, and returns its exact output. */
function gitExact(
  repoDir: string,
  args: readonly string[],
  input = "",
): string {
  return execFileSync("git", ["-C", repoDir, ...args], { encoding: "utf8", input, stdio: "pipe" });
}

/** Runs one git command in the folder and returns its output without the last line break. */
function git(
  repoDir: string,
  args: readonly string[],
): string {
  return gitExact(repoDir, args).trimEnd();
}

/** Throws when the folder is not the top of its own repository, so a parent repository is never touched. */
export function assertOwnRepository(repoDir: string): void {
  const top = realpathSync(git(repoDir, ["rev-parse", "--show-toplevel"]));

  if (top !== realpathSync(repoDir)) {
    throw new Error(`${repoDir} is not a git repository of its own, it belongs to ${top}`);
  }
}

/** Returns the full id of a commit, branch or tag. */
export function commitId(
  repoDir: string,
  ref = "HEAD",
): string {
  return git(repoDir, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

/** Puts the files of the given commit in the folder, dropping all unsaved changes. */
export function checkoutClean(
  repoDir: string,
  ref: string,
): void {
  assertOwnRepository(repoDir);
  git(repoDir, ["reset", "--quiet", "--hard"]);
  git(repoDir, ["clean", "--quiet", "-fd"]);
  git(repoDir, ["checkout", "--quiet", "--detach", commitId(repoDir, ref)]);
}

/** Switches to a branch that starts at the given commit, dropping all unsaved changes. */
export function startCleanBranch(
  repoDir: string,
  branch: string,
  startAt: string,
): void {
  const start = commitId(repoDir, startAt);

  checkoutClean(repoDir, start);
  git(repoDir, ["checkout", "--quiet", "-B", branch]);
}

/** Applies a patch to the files, and changes nothing when any part of it does not fit. */
export function applyPatch(
  repoDir: string,
  patch: string,
): void {
  assertOwnRepository(repoDir);
  gitExact(repoDir, ["apply", "-"], patch);
}

/** Returns the changes of tracked files that are not committed, as a patch. */
export function uncommittedPatch(repoDir: string): string {
  assertOwnRepository(repoDir);

  return gitExact(repoDir, ["diff", "--no-color", "--no-ext-diff", "HEAD"]);
}

/** Returns the message and the changes of one commit, only for files in the given folder. */
export function showCommit(
  repoDir: string,
  ref: string,
  folder: string,
): string {
  return git(repoDir, ["show", "--no-color", "--no-ext-diff", "--format=%s%n%n%b", commitId(repoDir, ref), "--", folder]);
}

/** Returns the files that one commit changed. */
export function filesOfCommit(
  repoDir: string,
  ref: string,
): string[] {
  const files = git(repoDir, ["show", "--name-only", "--no-renames", "--format=", commitId(repoDir, ref)]);

  return files.split("\n").filter((file) => file !== "");
}

/** Returns the content of a file as it was in one commit. */
export function fileAt(
  repoDir: string,
  ref: string,
  file: string,
): string {
  return gitExact(repoDir, ["show", `${commitId(repoDir, ref)}:${file}`]);
}

/** Returns the line numbers that one commit added or changed in a file. */
export function linesChangedBy(
  repoDir: string,
  ref: string,
  file: string,
): number[] {
  const diff = git(repoDir, ["show", "--unified=0", "--no-color", "--no-ext-diff", "--format=", commitId(repoDir, ref), "--", file]);

  return [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].flatMap(([, start, count = "1"]) =>
    Array.from({ length: Number(count) }, (_value, index) => Number(start) + index),
  );
}

/** Returns all committed files in a folder. */
export function listFiles(
  repoDir: string,
  folder: string,
): string[] {
  return git(repoDir, ["ls-files", "--", folder]).split("\n").filter((file) => file !== "");
}

/** Returns the files changed since the given commit, including new files that are not committed. */
export function changedFiles(
  repoDir: string,
  since: string,
): string[] {
  assertOwnRepository(repoDir);
  const tracked = git(repoDir, ["diff", "--name-only", "--no-renames", since]);
  const untracked = git(repoDir, ["ls-files", "--others", "--exclude-standard"]);
  const files = [...tracked.split("\n"), ...untracked.split("\n")].filter((file) => file !== "");

  return [...new Set(files)].sort();
}

/** Commits all changes and returns the commit id, or returns the current one when nothing changed. */
export function commitAll(
  repoDir: string,
  message: string,
): string {
  assertOwnRepository(repoDir);
  git(repoDir, ["add", "--all"]);

  if (git(repoDir, ["status", "--porcelain"]) !== "") {
    git(repoDir, [...BOT_IDENTITY, "commit", "--quiet", "--no-verify", "--message", message]);
  }

  return commitId(repoDir);
}
