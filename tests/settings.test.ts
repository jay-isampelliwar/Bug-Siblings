import { describe, expect, it } from "vitest";
import { budgetUsd, targetSettings } from "../src/settings.ts";

describe("budgetUsd", () => {
  it("is 0.5 by default, and refuses a value that is not a number", () => {
    expect(budgetUsd(undefined)).toBe(0.5);
    expect(budgetUsd("0.1")).toBe(0.1);
    expect(() => budgetUsd("0,1")).toThrow(/must be a number/);
    expect(() => budgetUsd("-1")).toThrow(/must be a number/);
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
