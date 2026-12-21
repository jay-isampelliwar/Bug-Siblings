import { describe, expect, it } from "vitest";
import { chooseFixer, chosenJob } from "../src/jobs.ts";

describe("chooseFixer", () => {
  const target = { targetDir: "/repo", baseRef: "night", sourceDir: "pypdf" };

  it("needs a key only when there is no ready patch", () => {
    expect(chooseFixer({ BUG_SIBLINGS_PATCH: "x.patch" }, target, "/data").maxTries).toBe(1);
    expect(chooseFixer({ OPENROUTER_API_KEY: "key" }, target, "/data").maxTries).toBe(3);
    expect(() => chooseFixer({}, target, "/data")).toThrow(/OPENROUTER_API_KEY is not set/);
  });
});

describe("chosenJob", () => {
  it("is fix by default, and refuses an unknown job", () => {
    expect(chosenJob(undefined)).toBe("fix");
    expect(chosenJob("hunt")).toBe("hunt");
    expect(() => chosenJob("hnut")).toThrow(/must be fix, hunt, prove, night/);
  });
});
