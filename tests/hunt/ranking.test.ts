import { describe, expect, it } from "vitest";
import { isSuspect, rankOpinions } from "../../src/hunt/ranking.ts";
import type { Opinion } from "../../src/hunt/types.ts";

describe("rankOpinions", () => {
  it("puts sure mistakes first, then by growth, and cleared places at the end", () => {
    const opinion = (
      name: string,
      hasMistake: boolean,
      confidence: Opinion["confidence"],
      growth: number,
    ): Opinion => ({ name, file: "a.py", hasMistake, confidence, trigger: "", growth });

    const list = [
      opinion("shrinks", false, "high", 0.5),
      opinion("same-size", false, "low", 1),
      opinion("grows-4", false, "high", 4),
      opinion("grows-100", false, "low", 100),
      opinion("unsure-mistake", true, "low", 0),
      opinion("sure-mistake", true, "high", 0),
    ];

    const ranked = rankOpinions(list);

    expect(ranked.map(({ name }) => name)).toEqual([
      "sure-mistake",
      "unsure-mistake",
      "grows-100",
      "grows-4",
      "same-size",
      "shrinks",
    ]);

    expect(ranked.filter(isSuspect)).toHaveLength(4);
  });
});
