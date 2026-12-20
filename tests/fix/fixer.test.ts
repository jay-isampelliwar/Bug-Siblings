import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyEdits, parseEdits } from "../../src/fix/edits.ts";
import { aiFixer } from "../../src/fix/fixer.ts";
import type { FixRequest, FixResult } from "../../src/fix/types.ts";
import { applyPatch, changedFiles, checkoutClean, commitAll } from "../../src/tools/git.ts";
import { openLedger } from "../../src/tools/spend.ts";

const SOURCE = "def decode(data):\n    return data\n\n";
const EDIT = { old_text: "    return data\n", new_text: "    check(data)\n    return data\n" };
const MODEL = { inputUsdPerMillion: 1, outputUsdPerMillion: 1, maxOutputTokens: 100 };

let dir: string;
let repo: string;
let oldFixCommit: string;
let prompts: string[];
let models: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-fixer-"));
  repo = join(dir, "repo");
  prompts = [];
  models = [];
  execFileSync("git", ["init", "--quiet", "--initial-branch=night", repo]);
  mkdirSync(join(repo, "pypdf"));
  writeFileSync(join(repo, "pypdf/lzw.py"), "no limit\n");
  commitAll(repo, "Start");
  writeFileSync(join(repo, "pypdf/lzw.py"), "with limit\n");
  writeFileSync(join(repo, "pypdf/filters.py"), SOURCE);
  oldFixCommit = commitAll(repo, "Limit LZW");
  writeFileSync(join(dir, "proof.py"), "proof code\n");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Asks the fixer with a fake model that gives one fixed answer. */
function fixWith(
  content: string,
  earlierTries: FixRequest["earlierTries"] = [],
  finishReason = "stop",
): Promise<FixResult> {
  const fakeFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { model: string; messages: { content: string }[] };
    prompts.push(body.messages[1]?.content ?? "");
    models.push(body.model);

    return Response.json({ choices: [{ finish_reason: finishReason, message: { content } }], usage: { cost: 0.001 } });
  };

  const fixer = aiFixer({
    client: { apiKey: "key", ledger: openLedger(join(dir, "spend.jsonl"), 1), fetch: fakeFetch },
    models: [
      { ...MODEL, id: "cheap" },
      { ...MODEL, id: "strong" },
    ],
    repoDir: repo,
    baseRef: "night",
    sourceDir: "pypdf",
    suspect: { name: "decode", file: "pypdf/filters.py", oldFixCommit },
  });

  return fixer.makeFix({ proof: join(dir, "proof.py"), failure: "DID NOT RAISE", earlierTries });
}

describe("aiFixer", () => {
  it("turns the edits into a patch that fits, and leaves the old code clean", async () => {
    const fix = await fixWith(JSON.stringify({ edits: [EDIT] }));

    expect(fix).toMatchObject({ problem: "", model: "cheap", costUsd: 0.001 });
    expect(changedFiles(repo, "night")).toEqual([]);

    applyPatch(repo, fix.patch);
    expect(readFileSync(join(repo, "pypdf/filters.py"), "utf8")).toContain("    check(data)\n");
    checkoutClean(repo, "night");
  });

  it("shows the old fix, the file, the test and its result to the model", async () => {
    await fixWith(JSON.stringify({ edits: [EDIT] }));

    expect(prompts[0]).toContain("+with limit");
    expect(prompts[0]).toContain(SOURCE);
    expect(prompts[0]).toContain("proof code");
    expect(prompts[0]).toContain("DID NOT RAISE");
    expect(prompts[0]).not.toContain("refused_try");
  });

  it("uses the next model with the reason of the refused try", async () => {
    await fixWith(JSON.stringify({ edits: [EDIT] }), [{ patch: "bad patch", reason: "old test failed", output: "trace" }]);

    expect(models).toEqual(["strong"]);
    expect(prompts[0]).toMatch(/<refused_try_1>[^]*bad patch[^]*old test failed[^]*trace/);
  });

  it.each([
    ["a text that is not JSON", "sorry", "stop", /the edits do not fit/],
    ["an empty answer", '{"edits":[]}', "stop", /the answer has no edits/],
    ["a text that is not in the file", '{"edits":[{"old_text":"abc","new_text":""}]}', "stop", /found 0 times/],
    ["an answer that was cut", '{"edits":[', "length", /cut before its end/],
  ])("gives a problem and no patch for %s", async (_name, content, finishReason, problem) => {
    const fix = await fixWith(content, [], finishReason);

    expect(fix.patch).toBe("");
    expect(fix.problem).toMatch(problem);
    expect(fix.costUsd).toBe(0.001);
    expect(changedFiles(repo, "night")).toEqual([]);
  });
});

describe("applyEdits", () => {
  it("refuses an old text that is found twice", () => {
    expect(() => applyEdits("a\na\n", [{ old_text: "a", new_text: "b" }])).toThrow(/found 2 times/);
  });

  it("keeps dollar signs in the new text as they are", () => {
    expect(applyEdits("a", [{ old_text: "a", new_text: "$& $1" }])).toBe("$& $1");
  });
});

describe("parseEdits", () => {
  it("refuses an edit without old_text", () => {
    expect(() => parseEdits('{"edits":[{"new_text":"x"}]}')).toThrow(/no old_text/);
  });
});
