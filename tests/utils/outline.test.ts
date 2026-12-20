import { describe, expect, it } from "vitest";
import { definitionOf, namesAtLines, namesEndingWith, outline } from "../../src/utils/outline.ts";

const SOURCE = `LIMIT = 1

class A:
    """Text."""

    def decode(
        self,
        data,
    ) -> bytes:
        return data

    def other(self):
        pass

class B(A):
    async def decode(self):

        return 2
# end
def last(): return 3
`;

describe("outline", () => {
  it("keeps only class and function lines with their spaces", () => {
    expect(outline(SOURCE).split("\n")).toEqual([
      "class A:",
      "    def decode(",
      "    def other(self):",
      "class B(A):",
      "    async def decode(self):",
      "def last(): return 3",
    ]);
  });
});

describe("definitionOf", () => {
  it("returns the full function, also when its arguments are on many lines", () => {
    expect(definitionOf(SOURCE, "A.decode")).toBe(
      "    def decode(\n        self,\n        data,\n    ) -> bytes:\n        return data",
    );
  });

  it("finds the method of the right class", () => {
    expect(definitionOf(SOURCE, "B.decode")).toContain("return 2");
    expect(definitionOf(SOURCE, "last")).toBe("def last(): return 3");
  });

  it("returns null for a name that is not there", () => {
    expect(definitionOf(SOURCE, "B.other")).toBeNull();
    expect(definitionOf(SOURCE, "")).toBeNull();
  });
});

describe("namesAtLines", () => {
  it("finds the innermost function of each line, and nothing for a line outside", () => {
    expect(namesAtLines(SOURCE, [1, 9, 10, 13])).toEqual(["A.decode", "A.other"]);
    expect(namesAtLines(SOURCE, [18, 20])).toEqual(["B.decode", "last"]);
  });
});

describe("namesEndingWith", () => {
  it("finds all functions with the same short name", () => {
    expect(namesEndingWith(SOURCE, ["decode"])).toEqual(["A.decode", "B.decode"]);
  });
});
