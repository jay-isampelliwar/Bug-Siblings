/** Reads the code that the hunt needs from the repository. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileAt, filesOfCommit, linesChangedBy, listFiles } from "../tools/git.ts";
import { namesAtLines } from "../utils/outline.ts";
import type { HunterOptions } from "./types.ts";

const MAX_FILE_CHARACTERS = 250_000;

/** Returns all Python files that are small enough for one cheap question, with their source. */
export function readSources(options: HunterOptions): Map<string, string> {
  const files = listFiles(options.repoDir, options.sourceDir).filter((file) => file.endsWith(".py"));
  const sources = files.map((file) => [file, readFileSync(join(options.repoDir, file), "utf8")] as const);

  return new Map(sources.filter(([, source]) => source.length <= MAX_FILE_CHARACTERS));
}

/** Returns the names of all classes and functions that the old fix changed. */
export function fixedNames(options: HunterOptions): string[] {
  const { repoDir, oldFixCommit, sourceDir } = options;
  const files = filesOfCommit(repoDir, oldFixCommit).filter((file) => file.startsWith(`${sourceDir}/`));

  return files.flatMap((file) =>
    namesAtLines(fileAt(repoDir, oldFixCommit, file), linesChangedBy(repoDir, oldFixCommit, file)),
  );
}
