import { describe, expect, it } from "vitest";
import type { Opinion } from "../../src/hunt/types.ts";
import { mistakeKind, proofProblem, proofRule } from "../../src/prove/kinds.ts";
import type { PytestResult } from "../../src/tools/pytest.ts";

/** Creates an opinion with the facts that decide the kind. */
function opinion(
  growth: number,
  stops?: boolean,
): Opinion {
  return { name: "f", file: "a.py", hasMistake: true, confidence: "high", trigger: "", growth, stops };
}

/** Creates a failed result on the old code with the facts that the plugins saw. */
function failed(facts: Partial<PytestResult>): PytestResult {
  return { outcome: "failed", reason: "x", output: "", durationMs: 1, functionCalled: true, ...facts };
}

describe("mistakeKind", () => {
  it("reads the kind from the facts, where a loop comes first", () => {
    expect(mistakeKind(opinion(4, false))).toBe("endless_loop");
    expect(mistakeKind(opinion(4, true))).toBe("too_much_output");
    expect(mistakeKind(opinion(1))).toBe("other");
  });
});

describe("proofProblem", () => {
  it("counts a loop only when the function did not end by itself", () => {
    expect(proofProblem("endless_loop", "f", failed({ maxCallDepth: 960 }))).toBeNull();
    expect(proofProblem("endless_loop", "f", failed({ longestCallSeconds: 5 }))).toBeNull();
    expect(proofProblem("endless_loop", "f", failed({ stillRunning: true }))).toBeNull();
    expect(proofProblem("endless_loop", "f", { ...failed({}), outcome: "timeout" })).toBeNull();
    expect(proofProblem("endless_loop", "f", failed({ maxCallDepth: 1, longestCallSeconds: 0 }))).toMatch(
      /f ended by itself/,
    );
  });

  it("counts too much output only when the memory grew by 50 MB or more", () => {
    expect(proofProblem("too_much_output", "f", failed({ memoryGrowthBytes: 2_000_000_000 }))).toBeNull();
    expect(proofProblem("too_much_output", "f", failed({ memoryGrowthBytes: 4_000_000 }))).toMatch(/only 4 MB/);
  });

  it("asks nothing more for another kind, and tells the test writer each rule", () => {
    expect(proofProblem("other", "f", failed({}))).toBeNull();
    expect(proofRule("endless_loop")).toMatch(/more than 100 times/);
  });
});
