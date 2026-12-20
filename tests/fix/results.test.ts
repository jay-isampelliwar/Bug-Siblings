import { describe, expect, it } from "vitest";
import { stopReason } from "../../src/fix/results.ts";
import { fixBranch } from "../../src/fix/try-steps.ts";

describe("fixBranch", () => {
  it("makes one flat name, so two tasks can not block each other", () => {
    expect(fixBranch("commit-1/x")).toBe("fix/commit-1-x");
  });
});

describe("stopReason", () => {
  it("holds the task when the safety check gave no clear answer", () => {
    expect(stopReason({ prove: { proved: true } })).toBe("held_for_private_report");
    expect(stopReason({})).toBe("not_proved");
  });
});
