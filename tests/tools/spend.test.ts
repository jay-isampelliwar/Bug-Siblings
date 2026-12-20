import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openLedger, SpendingLimitError } from "../../src/tools/spend.ts";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bs-spend-"));
  path = join(dir, "spend.jsonl");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("openLedger", () => {
  it("replaces the highest cost with the real cost", () => {
    const ledger = openLedger(path, 1);
    ledger.reserve("a", 0.9);
    ledger.settle("a", 0.1);
    ledger.reserve("b", 0.8);

    expect(ledger.spentUsd()).toBeCloseTo(0.9);
  });

  it("refuses a call that can cross the limit, and writes nothing", () => {
    const ledger = openLedger(path, 0.5);
    ledger.reserve("a", 0.4);

    expect(() => ledger.reserve("b", 0.2)).toThrow(SpendingLimitError);
    expect(ledger.spentUsd()).toBeCloseTo(0.4);
  });

  it("still counts a call that was cut, after a restart", () => {
    openLedger(path, 0.5).reserve("cut", 0.4);

    expect(() => openLedger(path, 0.5).reserve("next", 0.2)).toThrow(/\$0.4000 used/);
  });
});
