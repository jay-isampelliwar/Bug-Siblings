/** Git actions on the target repository, each safe to run twice. */

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

const BOT_IDENTITY = ["-c", "user.name=Bug Siblings", "-c", "user.email=bug-siblings@localhost"];

/** Runs one git command in the folder, with an optional input text, and returns its output. */
function git(
  repoDir: string,
  args: readonly string[],
  input = "",
): string {
  return execFileSync("git", ["-C", repoDir, ...args], { encoding: "utf8", input, stdio: "pipe" }).trimEnd();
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
  git(repoDir, ["apply", "-"], patch);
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
