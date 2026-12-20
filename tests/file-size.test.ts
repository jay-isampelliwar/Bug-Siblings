import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MAX_LINES = 200;
const ROOT = join(import.meta.dirname, "..");

describe("file size", () => {
  it(`keeps every code file within ${MAX_LINES} lines`, () => {
    const files = globSync("{src,tests}/**/*.ts", { cwd: ROOT });
    const sizes = files.map((file) => ({ file, lines: readFileSync(join(ROOT, file), "utf8").trimEnd().split("\n").length }));

    expect(files.length).toBeGreaterThan(0);
    expect(sizes.filter(({ lines }) => lines > MAX_LINES)).toEqual([]);
  });
});
