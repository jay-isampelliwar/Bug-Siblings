import { describe, expect, it } from "vitest";
import { addNamesakes, parseDoubt, parseFileChoice, parsePlaces } from "../../src/hunt/answers.ts";
import { isSuspect } from "../../src/hunt/ranking.ts";
import type { Opinion } from "../../src/hunt/types.ts";
import { FILTERS, place } from "../helpers/hunt.ts";

describe("parseFileChoice", () => {
  it("puts files of the old fix first, and drops unknown and repeated paths", () => {
    const text = JSON.stringify({ mistake: "m", files: ["b.py", "../.env", "a.py", "b.py"] });

    expect(parseFileChoice(text, ["a.py", "tests/a.py"], ["a.py", "b.py", "c.py"]).files).toEqual(["a.py", "b.py"]);
  });

  it("refuses an answer of another shape", () => {
    expect(() => parseFileChoice('{"files":[]}', [], [])).toThrow(/no mistake/);
  });
});

describe("parsePlaces", () => {
  it("drops names that are not in the code, and repeated names", () => {
    const places = ["Other.decode", "Invented.decode", "Other.decode"].map((name) => place(name, false));
    const found = parsePlaces(JSON.stringify({ places }), "f.py", FILTERS);

    expect(found).toEqual([{ name: "Other.decode", file: "f.py", isProtected: false, note: "note about Other.decode" }]);
  });
});

describe("addNamesakes", () => {
  it("adds functions with the name of the fixed one that the model forgot", () => {
    const listed = [{ name: "read", file: "f.py", isProtected: false, note: "" }];
    const places = addNamesakes(listed, "f.py", FILTERS, ["LZW.decode", "LZW.__init__"]);

    expect(places.map(({ name }) => name)).toEqual(["Other.decode", "read"]);
  });

  it("adds nothing when the model listed it", () => {
    const listed = [{ name: "Other.decode", file: "f.py", isProtected: true, note: "" }];

    expect(addNamesakes(listed, "f.py", FILTERS, ["LZW.decode"])).toEqual(listed);
  });
});

describe("parseDoubt", () => {
  const asked = { name: "a", file: "a.py", isProtected: false, note: "" };

  /** Reads an answer with the given sizes. */
  function withSizes(
    fixedBytes: number,
    bytesPerInputByte: number,
    stops = true,
  ): Opinion {
    const answer = {
      trigger: "t",
      fixed_bytes: fixedBytes,
      bytes_per_input_byte: bytesPerInputByte,
      stops_on_worst_input: stops,
      has_mistake: false,
      confidence: "high",
    };

    return parseDoubt(JSON.stringify(answer), asked);
  }

  it("does not count a fixed header as growth", () => {
    const header = withSizes(108, 1);

    expect(header.growth).toBeCloseTo(1.000108);
    expect(isSuspect(header)).toBe(false);
  });

  it("counts growth for each input byte", () => {
    expect(withSizes(0, 4).growth).toBe(4);
    expect(isSuspect(withSizes(0, 4))).toBe(true);
    expect(withSizes(0, 0.5).growth).toBe(0.5);
  });

  it("makes a suspect of a place that may never end, also when nothing grows", () => {
    const loop = withSizes(0, 0, false);

    expect(loop.stops).toBe(false);
    expect(isSuspect(loop)).toBe(true);
    expect(isSuspect(withSizes(0, 0))).toBe(false);
  });

  it("refuses an answer without a clear yes or no", () => {
    expect(() => parseDoubt('{"trigger":"t","confidence":"high"}', asked)).toThrow(/no trigger, sizes/);

    const noStops = { trigger: "t", fixed_bytes: 0, bytes_per_input_byte: 0, has_mistake: false, confidence: "high" };

    expect(() => parseDoubt(JSON.stringify(noStops), asked)).toThrow(/stops_on_worst_input/);
  });
});
