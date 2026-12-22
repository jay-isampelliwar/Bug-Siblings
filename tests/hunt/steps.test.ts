import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHuntSteps } from "../../src/hunt/steps.ts";
import { runPipeline, type PipelineResult } from "../../src/pipeline/run.ts";
import { commitAll } from "../../src/tools/git.ts";
import { openLedger } from "../../src/tools/spend.ts";
import { createLogger } from "../../src/utils/log.ts";
import { FILTERS, place } from "../helpers/hunt.ts";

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

/** Creates one second opinion as the model answers it. */
function doubt(
  hasMistake: boolean,
  bytesPerInputByte: number,
): Record<string, unknown> {
  const sizes = { fixed_bytes: 0, bytes_per_input_byte: bytesPerInputByte, stops_on_worst_input: true };

  return { trigger: "t", ...sizes, has_mistake: hasMistake, confidence: "high" };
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
