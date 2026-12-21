import { describe, expect, it } from "vitest";
import type { Opinion } from "../../src/hunt/types.ts";
import { pickSuspect } from "../../src/prove/suspects.ts";

/** Creates an opinion with the parts that decide if it is a suspect. */
function opinion(
  name: string,
  growth: number,
): Opinion {
  return { name, file: "a.py", hasMistake: false, confidence: "high", trigger: "", growth };
}

const OPINIONS = [opinion("grows", 4), opinion("also-grows", 2), opinion("cleared", 1)];

describe("pickSuspect", () => {
  it("takes the top suspect, or the one with the given name", () => {
    expect(pickSuspect(OPINIONS, undefined).name).toBe("grows");
    expect(pickSuspect(OPINIONS, "also-grows").name).toBe("also-grows");
  });

  it("refuses a cleared place, and lists the suspects", () => {
    expect(() => pickSuspect(OPINIONS, "cleared")).toThrow(/the suspects are: grows, also-grows/);
  });
});
