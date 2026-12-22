/** Runs chosen Python tests with a time limit and tells exactly how they ended. */

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxed, type Sandbox } from "./sandbox.ts";

const PASSED_EXIT_CODE = 0;
const FAILED_EXIT_CODE = 1;
const MAX_REASON_LENGTH = 500;
const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "python");
const BROKEN_TEST_ERRORS = ["ImportError", "ModuleNotFoundError", "NameError", "AttributeError", "SyntaxError"];

export type PytestOutcome = "passed" | "failed" | "timeout" | "error";

export interface PytestOptions {
  readonly python: string;
  readonly cwd: string;
  readonly tests: readonly string[];
  readonly timeoutMs: number;
  readonly sandbox?: Sandbox;
  readonly measureMemory?: boolean;
}

export interface PytestResult {
  readonly outcome: PytestOutcome;
  readonly reason: string;
  readonly output: string;
  readonly durationMs: number;
  readonly memoryGrowthBytes?: number;
}

interface ProcessEnd {
  readonly exitCode: number | null;
  readonly output: string;
  readonly timedOut: boolean;
}

/** Turns XML escapes back into normal characters. */
function decodeXml(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

/** Returns the message of every `failure` or `error` in a JUnit report. */
export function reportMessages(
  xml: string,
  kind: "failure" | "error",
): string[] {
  const matches = xml.matchAll(new RegExp(`<${kind} message="([^"]*)"`, "g"));

  return [...matches].map((match) => decodeXml(match[1] ?? ""));
}

/** Tells if the message means the test itself is broken, so it proves nothing. */
export function isBrokenTest(message: string): boolean {
  return BROKEN_TEST_ERRORS.some((name) => message.startsWith(`${name}:`));
}

/** Decides the outcome from the exit code and the JUnit report. */
export function readOutcome(
  exitCode: number | null,
  xml: string,
  output: string,
): Pick<PytestResult, "outcome" | "reason"> {
  if (exitCode === PASSED_EXIT_CODE) {
    return { outcome: "passed", reason: "" };
  }

  const failures = reportMessages(xml, "failure");
  const errors = [...reportMessages(xml, "error"), ...failures.filter(isBrokenTest)];

  if (exitCode !== FAILED_EXIT_CODE || errors.length > 0 || failures.length === 0) {
    const reason = errors[0] ?? (output.trim() || `pytest ended with exit code ${exitCode}`);

    return { outcome: "error", reason: reason.slice(-MAX_REASON_LENGTH) };
  }

  return { outcome: "failed", reason: (failures[0] ?? "").slice(0, MAX_REASON_LENGTH) };
}

/** Runs a command with a small clean environment, and kills it with its children after the time limit. */
function runProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  extraEnv: Readonly<Record<string, string>>,
): Promise<ProcessEnd> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      detached: true,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, PYTHONDONTWRITEBYTECODE: "1", ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let timedOut = false;

    const keepOutput = (data: Buffer): void => {
      output = (output + data.toString()).slice(-10 * MAX_REASON_LENGTH);
    };

    const timer = setTimeout(() => {
      timedOut = true;

      if (child.pid !== undefined) {
        process.kill(-child.pid, "SIGKILL");
      }
    }, timeoutMs);

    child.stdout.on("data", keepOutput);
    child.stderr.on("data", keepOutput);

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.once("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, output, timedOut });
    });
  });
}

/** Returns the text of the report, or an empty text when pytest did not write one. */
function readReport(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Returns the memory growth that the plugin wrote, or nothing when it wrote no number. */
function readMemoryGrowth(path: string): Pick<PytestResult, "memoryGrowthBytes"> {
  const text = readReport(path).trim();

  return /^\d+$/.test(text) ? { memoryGrowthBytes: Number(text) } : {};
}

/** Runs the tests and returns passed, failed, timeout, or error when the test itself is broken. */
export async function runPytest(options: PytestOptions): Promise<PytestResult> {
  const reportDir = mkdtempSync(join(tmpdir(), "bs-pytest-"));
  const reportPath = join(reportDir, "report.xml");
  const peakPath = join(reportDir, "memory.txt");
  const plugin = options.measureMemory ? ["-p", "memory_peak"] : [];
  const memoryEnv = { PYTHONPATH: PLUGIN_DIR, MEMORY_PEAK_FILE: peakPath };
  const extraEnv: Record<string, string> = options.measureMemory ? memoryEnv : {};
  const report = `--junitxml=${reportPath}`;
  const pytest = [options.python, "-m", "pytest", "-q", "-p", "no:cacheprovider", ...plugin, report, ...options.tests];
  const [command = "", ...args] = options.sandbox ? sandboxed(pytest, options.cwd, options.sandbox) : pytest;
  const startedAt = Date.now();

  try {
    const end = await runProcess(command, args, options.cwd, options.timeoutMs, extraEnv);
    const durationMs = Date.now() - startedAt;

    if (end.timedOut) {
      return { outcome: "timeout", reason: `no result in ${options.timeoutMs} ms`, output: end.output, durationMs };
    }

    const outcome = readOutcome(end.exitCode, readReport(reportPath), end.output);

    return { ...outcome, output: end.output, durationMs, ...readMemoryGrowth(peakPath) };
  } finally {
    rmSync(reportDir, { recursive: true, force: true });
  }
}
