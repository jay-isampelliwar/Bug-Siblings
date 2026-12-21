import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SqliteOmegaDurableTaskJournalStore,
  type JsonValue,
  type OmegaDurableTaskStepDefinition,
} from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Opinion } from "../../src/hunt/types.ts";
import { runNight, type NightParts } from "../../src/night/run.ts";
import { noSleep, recordingLogger } from "../helpers/pipeline.ts";

let dataDir: string;
let journal: SqliteOmegaDurableTaskJournalStore;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "bs-night-"));
  journal = await SqliteOmegaDurableTaskJournalStore.open(join(dataDir, "journal.sqlite"));
});

afterEach(() => {
  journal.close();
  rmSync(dataDir, { recursive: true, force: true });
});

/** Creates a suspect opinion that grows by the given amount. */
function opinion(
  name: string,
  growth: number,
): Opinion {
  return { name, file: "pypdf/filters.py", hasMistake: false, confidence: "high", trigger: "many z", growth };
}

/** Creates steps that only return the given results, and counts how often each ran. */
function steps(
  results: Record<string, JsonValue>,
  counts: Record<string, number>,
): OmegaDurableTaskStepDefinition[] {
  return Object.entries(results).map(([stepId, result]) => ({
    stepId,
    stepKind: "activity" as const,
    handler: () => {
      counts[stepId] = (counts[stepId] ?? 0) + 1;

      return { result };
    },
  }));
}

interface FakeNight {
  readonly latest?: string;
  readonly proved?: boolean;
  readonly accepted?: boolean;
  readonly huntFails?: boolean;
}

/** Creates fake parts, and keeps the proof path that the fix task was given. */
function fakeParts(
  fake: FakeNight,
  counts: Record<string, number>,
  seen: { proof?: string },
): NightParts {
  return {
    huntSteps: () => [
      ...steps({ choose_files: { mistake: "no output limit" } }, counts),
      {
        stepId: "doubt_places",
        stepKind: "activity",
        handler: () => {
          counts.doubt_places = (counts.doubt_places ?? 0) + 1;

          if (fake.huntFails) {
            throw new Error("model is down");
          }

          const opinions = [opinion("ASCII85Decode", 4), opinion("Other", 2), opinion("Cleared", 1)];

          return { result: { opinions: opinions as unknown as JsonValue } };
        },
      },
    ],
    proveSteps: () => steps({ check_test: { proved: fake.proved ?? true, latest: fake.latest ?? "passed" } }, counts),
    fixSteps: (_target, proof) => {
      seen.proof = proof;

      return steps({ safety_check: { decision: "continue" }, judge: { accepted: fake.accepted ?? true } }, counts);
    },
  };
}

/** Runs the night with fake parts and one try for each task. */
async function night(
  fake: FakeNight,
  counts: Record<string, number> = {},
  seen: { proof?: string } = {},
  proofRoot = "/proofs",
) {
  const log = recordingLogger();
  const parts = fakeParts(fake, counts, seen);
  const options = { journal, log, runId: "run-1", oldFixCommit: "abc", maxSuspects: 1, proofRoot, parts };
  const result = await runNight({ ...options, maxAttempts: 1, retryDelayMs: 0, sleep: noSleep });

  return { result, log };
}

describe("runNight", () => {
  it("hunts, proves and fixes only the top suspect, with the saved test", async () => {
    const counts: Record<string, number> = {};
    const seen: { proof?: string } = {};
    const { result } = await night({}, counts, seen);

    expect(result).toEqual({ outcome: "succeeded", suspects: [{ name: "ASCII85Decode", result: "fix_accepted" }] });
    expect(seen.proof).toBe("/proofs/run-1-prove-ASCII85Decode/test_ascii85decode.py");
    expect(counts).toEqual({ choose_files: 1, doubt_places: 1, check_test: 1, safety_check: 1, judge: 1 });
  });

  it("gives the fix task a full path, also when the proof folder is relative", async () => {
    const seen: { proof?: string } = {};
    await night({}, {}, seen, ".omega/proofs");

    expect(seen.proof).toBe(join(process.cwd(), ".omega/proofs/run-1-prove-ASCII85Decode/test_ascii85decode.py"));
  });

  it.each([
    [{ latest: "failed" }, "held_open_in_latest"],
    [{ latest: "error" }, "held_latest_unknown"],
    [{ proved: false }, "not_proved"],
  ])("does not fix when the proof gives %j", async (fake, expected) => {
    const counts: Record<string, number> = {};
    const { result } = await night(fake, counts);

    expect(result.suspects).toEqual([{ name: "ASCII85Decode", result: expected }]);
    expect(counts.judge).toBeUndefined();
  });

  it("tells when every fix was refused", async () => {
    const { result } = await night({ accepted: false });

    expect(result.suspects[0]?.result).toBe("fix_refused");
  });

  it("repeats no finished task on the next run", async () => {
    const counts: Record<string, number> = {};
    await night({}, counts);
    const { result } = await night({}, counts);

    expect(result.suspects[0]?.result).toBe("fix_accepted");
    expect(counts).toEqual({ choose_files: 1, doubt_places: 1, check_test: 1, safety_check: 1, judge: 1 });
  });

  it("stops and fails when the hunt fails", async () => {
    const counts: Record<string, number> = {};
    const { result, log } = await night({ huntFails: true }, counts);

    expect(result).toEqual({ outcome: "failed", suspects: [] });
    expect(counts.check_test).toBeUndefined();
    expect(log.events("night_end")[0]?.fields.reason).toBe("hunt_failed");
  });
});
