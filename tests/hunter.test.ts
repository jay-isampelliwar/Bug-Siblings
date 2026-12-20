import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addNamesakes, parseDoubt, parseFileChoice, parsePlaces } from "../src/hunt/answers.ts";
import { isSuspect, rankOpinions } from "../src/hunt/ranking.ts";
import { createHuntSteps } from "../src/hunt/steps.ts";
import type { Opinion } from "../src/hunt/types.ts";
import { runPipeline, type PipelineResult } from "../src/pipeline/run.ts";
import { commitAll } from "../src/tools/git.ts";
import { openLedger } from "../src/tools/spend.ts";
import { createLogger } from "../src/utils/log.ts";

const FILTERS = "class LZW:\n    def decode(self):\n        pass\n\nclass Other:\n    def decode(self):\n        pass\n";
const MODEL = { id: "cheap", inputUsdPerMillion: 1, outputUsdPerMillion: 1, maxOutputTokens: 100 };

let dir: string;
let repo: string;
let oldFixCommit: string;
let lines: string[];
let prompts: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-hunter-"));
  repo = join(dir, "repo");
  lines = [];
  prompts = [];
  execFileSync("git", ["init", "--quiet", "--initial-branch=night", repo]);
  mkdirSync(join(repo, "pypdf"));
  writeFileSync(join(repo, "pypdf/filters.py"), FILTERS);
  writeFileSync(join(repo, "pypdf/reader.py"), "def read_all():\n    secret_body = 1\n");
  commitAll(repo, "Start");
  writeFileSync(join(repo, "pypdf/filters.py"), `LIMIT = 1\n${FILTERS}`);
  oldFixCommit = commitAll(repo, "Limit LZW");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Tells if a question is about the given file or function. */
function isAbout(
  prompt: string,
  name: string,
): boolean {
  return prompt.endsWith(`List the places in ${name}.`) || prompt.includes(`Test ${name} in `);
}

/** Runs the hunt with a fake model that answers by what the question is about. */
function hunt(answers: Readonly<Record<string, unknown>>): Promise<PipelineResult> {
  const log = createLogger({ out: (line) => lines.push(line) });

  const fakeFetch: typeof fetch = async (_url, init) => {
    const prompt = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[1]?.content ?? "";
    prompts.push(prompt);
    const key = Object.keys(answers).find((name) => isAbout(prompt, name)) ?? "choose";
    const choice = { finish_reason: "stop", message: { content: JSON.stringify(answers[key]) } };

    return Response.json({ choices: [choice], usage: { cost: 0.001 } });
  };

  const steps = createHuntSteps({
    log,
    client: { apiKey: "key", ledger: openLedger(join(dir, "spend.jsonl"), 1), fetch: fakeFetch },
    model: MODEL,
    repoDir: repo,
    baseRef: "night",
    sourceDir: "pypdf",
    oldFixCommit,
  });

  return runPipeline({ taskId: "hunt", journal: new InMemoryOmegaDurableTaskJournalStore(), steps, log, maxAttempts: 1 });
}

/** Creates one place as the model answers it. */
function place(
  name: string,
  isProtected: boolean,
): Record<string, unknown> {
  return { name, protected_in_code: isProtected, note: `note about ${name}` };
}

/** Creates one second opinion as the model answers it. */
function doubt(
  hasMistake: boolean,
  growth: number,
): Record<string, unknown> {
  return { trigger: "t", growth, has_mistake: hasMistake, confidence: "high" };
}

const ANSWERS = {
  "Other.decode": doubt(false, 4),
  read_all: doubt(false, 0.5),
  "pypdf/filters.py": { places: [place("LZW.decode", true), place("Other.decode", false)] },
  "pypdf/reader.py": { places: [place("read_all", false)] },
  choose: { mistake: "no limit", files: ["pypdf/reader.py"] },
};

describe("createHuntSteps", () => {
  it("makes a suspect of a place where the input grows, also when the model says it is harmless", async () => {
    const result = await hunt(ANSWERS);
    const log = lines.join("\n");

    expect(result.outcome).toBe("succeeded");
    expect(log).toMatch(/files="pypdf\/filters.py,pypdf\/reader.py"/);
    expect(log).toMatch(/step=list_places cost_usd=0.002 places=3 not_protected=2/);
    expect(log).toMatch(/event=suspect rank=1 name=Other.decode file=pypdf\/filters.py/);
    expect(log).toMatch(/event=cleared rank=2 name=read_all file=pypdf\/reader.py/);
  });

  it("shows names for choosing, one file for listing, and one function for doubting", async () => {
    await hunt(ANSWERS);
    const [choosing = "", ...others] = prompts;
    const doubting = others.find((prompt) => prompt.includes("Test Other.decode in")) ?? "";

    expect(prompts).toHaveLength(5);
    expect(choosing).toContain("+LIMIT = 1");
    expect(choosing).toContain("def read_all():");
    expect(choosing).not.toContain("secret_body");
    expect(doubting).toContain("note about Other.decode");
    expect(doubting).toContain("def decode(self):");
    expect(doubting).not.toContain("class LZW");
    expect(others.some((prompt) => prompt.includes("Test LZW.decode"))).toBe(false);
  });
});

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
