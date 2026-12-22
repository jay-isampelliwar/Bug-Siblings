import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isBrokenTest, readOutcome, reportMessages, runPytest, type PytestResult } from "../../src/tools/pytest.ts";

const NOT_RAISED = `<testcase><failure message="Failed: DID NOT RAISE &lt;class &apos;LimitReachedError&apos;&gt;">x</failure></testcase>`;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-fake-python-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs a small shell program in place of Python, with `$report` set to the report path. */
function runFake(
  script: string,
  timeoutMs = 5000,
  measureMemory = false,
): Promise<PytestResult> {
  const python = join(dir, "python");
  const findReport = 'for arg in "$@"; do case "$arg" in --junitxml=*) report="${arg#--junitxml=}";; esac; done';
  writeFileSync(python, `#!/bin/sh\n${findReport}\n${script}\n`);
  chmodSync(python, 0o755);

  return runPytest({ python, cwd: dir, tests: ["test_x.py"], timeoutMs, measureMemory });
}

const REAL_PYTHON = join(homedir(), "pypdf-venv/bin/python");

/** Runs one real Python test with the memory plugin, and returns the growth in MB. */
async function realGrowthMb(body: string): Promise<number | undefined> {
  writeFileSync(join(dir, "test_x.py"), `def test_x():\n    ${body}\n`);

  const options = { python: REAL_PYTHON, cwd: dir, tests: ["test_x.py"], timeoutMs: 60_000, measureMemory: true };
  const result = await runPytest(options);

  expect(result.outcome).toBe("passed");

  return result.memoryGrowthBytes === undefined ? undefined : result.memoryGrowthBytes / 1_000_000;
}

describe("memory measuring", () => {
  it("reads the growth that the plugin writes, only when asked", async () => {
    const script = 'case "$*" in *"-p memory_peak"*) echo 1234 > "$MEMORY_PEAK_FILE";; esac; exit 0';

    expect((await runFake(script, 5000, true)).memoryGrowthBytes).toBe(1234);
    expect((await runFake(script)).memoryGrowthBytes).toBeUndefined();
  });

  it.skipIf(!existsSync(REAL_PYTHON))("tells if a chosen function really ran, also in another thread", async () => {
    const lib = ["class A:", "    def run(self):", "        return 1", "", "    def other(self):", "        return 2"];
    const test = ["import threading", "from lib_x import A", "", "def test_x():"];
    test.push("    t = threading.Thread(target=A().run)");
    writeFileSync(join(dir, "lib_x.py"), `${lib.join("\n")}\n`);
    writeFileSync(join(dir, "test_x.py"), `${[...test, "    t.start()", "    t.join()"].join("\n")}\n`);

    const watch = (name: string) =>
      runPytest({
        python: REAL_PYTHON,
        cwd: dir,
        tests: ["test_x.py"],
        timeoutMs: 60_000,
        watchFunction: { file: "lib_x.py", name },
      });

    expect(await watch("A.run")).toMatchObject({ outcome: "passed", functionCalled: true, maxCallDepth: 1 });
    expect(await watch("A.other")).toMatchObject({ outcome: "passed", functionCalled: false });
  });

  it.skipIf(!existsSync(REAL_PYTHON))("counts how deep a function and its inner functions go", async () => {
    const lib = ["def outer(n):", "    def inner(k):", "        return 0 if k == 0 else inner(k - 1)"];
    lib.push("    return inner(n)");
    writeFileSync(join(dir, "lib_x.py"), `${lib.join("\n")}\n`);
    writeFileSync(join(dir, "test_x.py"), "from lib_x import outer\n\ndef test_x():\n    outer(300)\n");

    const options = { python: REAL_PYTHON, cwd: dir, tests: ["test_x.py"], timeoutMs: 60_000 };
    const result = await runPytest({ ...options, watchFunction: { file: "lib_x.py", name: "outer" } });

    expect(result).toMatchObject({ outcome: "passed", functionCalled: true, stillRunning: false });
    expect(result.maxCallDepth).toBeGreaterThan(300);
  });

  it.skipIf(!existsSync(REAL_PYTHON))("measures the real memory of a Python test", async () => {
    expect(await realGrowthMb("data = bytearray(200_000_000)")).toBeGreaterThan(150);
    expect(await realGrowthMb("assert True")).toBeLessThan(20);
  });
});

describe("runPytest", () => {
  it("returns passed", async () => {
    expect(await runFake("exit 0")).toMatchObject({ outcome: "passed", reason: "" });
  });

  it("returns failed with the reason", async () => {
    const result = await runFake(`cat > "$report" <<'XML'\n${NOT_RAISED}\nXML\nexit 1`);

    expect(result).toMatchObject({ outcome: "failed", reason: "Failed: DID NOT RAISE <class 'LimitReachedError'>" });
  });

  it("returns error with the output when pytest cannot start", async () => {
    const result = await runFake("echo 'No module named pytest' >&2; exit 1");

    expect(result).toMatchObject({ outcome: "error", reason: "No module named pytest" });
  });

  it("stops the test and its child processes after the time limit", async () => {
    const result = await runFake("sleep 30 & sleep 30", 200);

    expect(result.outcome).toBe("timeout");
    expect(result.durationMs).toBeLessThan(5000);
  });

  it("does not give our API keys to the tested code", async () => {
    process.env.OPENROUTER_API_KEY = "secret-for-test";

    try {
      const result = await runFake('echo "key=[$OPENROUTER_API_KEY]"; exit 2');

      expect(result.reason).toBe("key=[]");
    } finally {
      delete process.env.OPENROUTER_API_KEY;
    }
  });

  it("rejects when Python is missing", async () => {
    const options = { python: join(dir, "missing"), cwd: dir, tests: [], timeoutMs: 1000 };

    await expect(runPytest(options)).rejects.toThrow(/ENOENT/);
  });
});

describe("readOutcome", () => {
  it("treats a broken test as error, never as failed", () => {
    const xml = `<failure message="ImportError: cannot import name &apos;ASCII86&apos;">x</failure>`;

    expect(readOutcome(1, xml, "")).toMatchObject({ outcome: "error" });
    expect(isBrokenTest("AttributeError: no attribute 'decod'")).toBe(true);
    expect(isBrokenTest("RecursionError: maximum recursion depth exceeded")).toBe(false);
  });

  it("gives the exit code when there is nothing else to show", () => {
    expect(readOutcome(5, "", "")).toEqual({ outcome: "error", reason: "pytest ended with exit code 5" });
  });
});

describe("reportMessages", () => {
  it("reads every message of one kind", () => {
    const xml = `<error message="a &amp;lt; b">x</error><failure message="line&#10;two &#x41;">y</failure>`;

    expect(reportMessages(xml, "error")).toEqual(["a &lt; b"]);
    expect(reportMessages(xml, "failure")).toEqual(["line\ntwo A"]);
  });
});
