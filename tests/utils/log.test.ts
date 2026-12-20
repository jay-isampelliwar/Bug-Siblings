import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger, formatLogLine } from "../../src/utils/log.ts";

const at = new Date("2026-12-20T10:00:00.000Z");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  vi.restoreAllMocks();
});

describe("formatLogLine", () => {
  it("writes a timestamp, level, event and key=value fields", () => {
    expect(formatLogLine(at, "info", "step_run", { step: "prove", sequence: 1, ok: true, none: null })).toBe(
      "2026-12-20T10:00:00.000Z INFO event=step_run step=prove sequence=1 ok=true none=null",
    );
  });

  it("quotes values with spaces and skips undefined fields", () => {
    expect(formatLogLine(at, "warn", "x", { message: "two words", skipped: undefined })).toBe(
      '2026-12-20T10:00:00.000Z WARN event=x message="two words"',
    );
  });

  it("works without fields", () => {
    expect(formatLogLine(at, "info", "hello")).toBe("2026-12-20T10:00:00.000Z INFO event=hello");
  });
});

describe("createLogger", () => {
  it("appends each line to the file and sends it to `out`", () => {
    dir = mkdtempSync(join(tmpdir(), "bs-log-"));
    const file = join(dir, "nested", "run.log");
    const lines: string[] = [];
    const log = createLogger({ file, out: (line) => lines.push(line), now: () => at });
    log.info("one");
    log.warn("two", { a: 1 });

    expect(readFileSync(file, "utf8")).toBe(
      "2026-12-20T10:00:00.000Z INFO event=one\n2026-12-20T10:00:00.000Z WARN event=two a=1\n",
    );
    expect(lines).toHaveLength(2);
  });

  it("prints to stdout by default and stays silent with out: null", () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    createLogger().info("printed");

    expect(write).toHaveBeenCalledTimes(1);
    expect(String(write.mock.calls[0]?.[0])).toMatch(/event=printed\n$/);
    createLogger({ out: null }).info("silent");

    expect(write).toHaveBeenCalledTimes(1);
  });
});
