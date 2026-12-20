import { describe, expect, it } from "vitest";
import { addNamesakes, parseDoubt, parseFileChoice, parsePlaces } from "../../src/hunt/answers.ts";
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
  it("refuses an answer without a clear yes or no", () => {
    const asked = { name: "a", file: "a.py", isProtected: false, note: "" };

    expect(() => parseDoubt('{"trigger":"t","confidence":"high"}', asked)).toThrow(/no trigger, growth/);
  });
});
