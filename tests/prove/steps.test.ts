import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runPipeline } from "../../src/pipeline/run.ts";
import { saveTest } from "../../src/prove/check.ts";
import { createTestWriterSteps } from "../../src/prove/steps.ts";
import { commitAll } from "../../src/tools/git.ts";
import { openLedger } from "../../src/tools/spend.ts";
import { createLogger } from "../../src/utils/log.ts";
import { FILTERS } from "../helpers/hunt.ts";

const FAKE_PYTHON = `#!/bin/sh
for arg in "$@"; do case "$arg" in --junitxml=*) report="\${arg#--junitxml=}";; *.py) test="$arg";; esac; done
grep -q "Other.decode()" "$test" && [ -n "\${SUSPECT_CALLED_FILE:-}" ] && echo '{"called": true}' > "$SUSPECT_CALLED_FILE"
grep -q BROKEN "$test" && { echo "<error message=\\"ImportError: no name\\">x</error>" > "$report"; exit 1; }
grep -q SHOWS_BUG "$test" && [ "$WHERE" = old ] && { echo "<failure message=\\"DID NOT RAISE\\">x</failure>" > "$report"; exit 1; }
exit 0
`;

const SHOWS = "from pypdf.filters import Other\n\ndef test_x():\n    Other.decode()  # SHOWS_BUG\n";
const PASSES = "from pypdf.filters import Other\n\ndef test_x():\n    Other.decode()\n";
const BROKEN = "from pypdf.filters import Other  # BROKEN\n";
const FAKE = "from pypdf.filters import Other\n\ndef test_x(monkeypatch):\n    Other.decode()  # SHOWS_BUG\n";
const NO_SUSPECT = "def test_x():\n    assert False  # SHOWS_BUG\n";

let dir: string;
let repo: string;
let lines: string[];
let prompts: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-prove-"));
  repo = join(dir, "repo");
  lines = [];
  prompts = [];
  execFileSync("git", ["init", "--quiet", "--initial-branch=night", repo]);
  mkdirSync(join(repo, "pypdf"));
  writeFileSync(join(repo, "pypdf/filters.py"), FILTERS);
  commitAll(repo, "Start");

  for (const where of ["old", "latest"]) {
    writeFileSync(join(dir, where), FAKE_PYTHON.replace("#!/bin/sh\n", `#!/bin/sh\nWHERE=${where}\n`));
    chmodSync(join(dir, where), 0o755);
  }
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes tests with a fake model that gives the next test of the list on each call. */
async function writeTests(...tests: readonly string[]): Promise<string> {
  const log = createLogger({ out: (line) => lines.push(line) });

  const fakeFetch: typeof fetch = async (_url, init) => {
    prompts.push((JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[1]?.content ?? "");
    const content = JSON.stringify({ test_code: tests[prompts.length - 1] ?? "" });

    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }], usage: { cost: 0.001 } });
  };

  const steps = createTestWriterSteps({
    log,
    client: { apiKey: "key", ledger: openLedger(join(dir, "spend.jsonl"), 1), fetch: fakeFetch },
    model: { id: "cheap", inputUsdPerMillion: 1, outputUsdPerMillion: 1, maxOutputTokens: 100 },
    maxTries: 3,
    target: {
      name: "Other.decode",
      file: "pypdf/filters.py",
      trigger: "a long input",
      mistake: "no limit",
      oldFixCommit: "night",
      kind: "other",
    },
    repoDir: repo,
    baseRef: "night",
    targetPython: join(dir, "old"),
    latestPython: join(dir, "latest"),
    timeoutMs: 5000,
    proofDir: join(dir, "proofs"),
  });

  await runPipeline({ taskId: "t", journal: new InMemoryOmegaDurableTaskJournalStore(), steps, log, maxAttempts: 1 });

  return lines.join("\n");
}

describe("createTestWriterSteps", () => {
  it("saves a test that fails on the old code, and stops there", async () => {
    const log = await writeTests(SHOWS);

    expect(log).toMatch(/step=check_test proved=true latest=passed reason="failed: DID NOT RAISE"/);
    expect(log).toMatch(/event=step_not_needed step=write_test_2 reason=already_proved/);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("def decode(self):");
    expect(existsSync(join(dir, "proofs", "test_other_decode.py"))).toBe(true);
  });

  it("refuses a test that passes, and gives the reason to the next try", async () => {
    const log = await writeTests(PASSES, SHOWS);

    expect(log).toMatch(/step=check_test proved=false .*reason="the test passes on the old code/);
    expect(log).toMatch(/step=check_test_2 proved=true/);
    expect(prompts[1]).toMatch(/<refused_test_1>[^]*the test passes on the old code/);
  });

  it("refuses a broken test, a test without the suspect, and a test with fake code", async () => {
    const log = await writeTests(BROKEN, NO_SUSPECT, FAKE);

    expect(log).toMatch(/step=check_test proved=false .*reason="the test is broken: ImportError: no name"/);
    expect(log).toMatch(/step=check_test_2 proved=false .*reason="the test never runs Other.decode, so/);
    expect(log).toMatch(/step=check_test_3 proved=false .*reason="the test replaces library code with fake code/);
    expect(log).not.toMatch(/proved=true/);
    expect(log).not.toMatch(/proof_saved/);
  });
});

describe("saveTest", () => {
  it("returns a full path, because pytest runs in another folder", () => {
    const path = saveTest(join("..", "..", dir, "proofs"), "A.decode", "x\n");

    expect(path).toBe(join(dir, "proofs", "test_a_decode.py"));
  });
});
