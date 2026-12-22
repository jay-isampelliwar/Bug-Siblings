/** Reads a suspect from a hunt that was saved in the journal. */

import { join } from "node:path";
import { SqliteOmegaDurableTaskJournalStore, type JsonValue } from "@future-agi/omega-core";
import { isSuspect } from "../hunt/ranking.ts";
import type { Opinion } from "../hunt/types.ts";
import { mistakeKind } from "./kinds.ts";
import type { ProofTarget } from "./types.ts";

/** Returns the chosen suspect of a saved hunt, or the top one when no name is given. */
export function pickSuspect(
  opinions: readonly Opinion[],
  name: string | undefined,
): Opinion {
  const suspects = opinions.filter(isSuspect);
  const picked = name ? suspects.find((opinion) => opinion.name === name) : suspects[0];

  if (picked === undefined) {
    const names = suspects.map((opinion) => opinion.name).join(", ") || "none";

    throw new Error(`no suspect ${name ?? ""} in the saved hunt, the suspects are: ${names}`);
  }

  return picked;
}

/** Returns the parts of an opinion that the test writer needs. */
function pickFields(opinion: Opinion): Pick<ProofTarget, "name" | "file" | "trigger"> {
  return { name: opinion.name, file: opinion.file, trigger: opinion.trigger };
}

/** Reads the mistake and the ranked opinions from the saved steps of a hunt, or throws when it is not finished. */
export function huntResults(
  saved: ReadonlyMap<string, JsonValue>,
  huntTaskId: string,
): { mistake: string; opinions: Opinion[] } {
  const { opinions } = (saved.get("doubt_places") ?? {}) as { opinions?: Opinion[] };
  const { mistake } = (saved.get("choose_files") ?? {}) as { mistake?: string };

  if (opinions === undefined || mistake === undefined) {
    throw new Error(`the hunt ${huntTaskId} is not finished, run npm run start:hunter first`);
  }

  return { mistake, opinions };
}

/** Returns all suspects of a finished hunt as targets to prove, best first. */
export function proofTargets(
  saved: ReadonlyMap<string, JsonValue>,
  huntTaskId: string,
  oldFixCommit: string,
): ProofTarget[] {
  const { mistake, opinions } = huntResults(saved, huntTaskId);

  return opinions
    .filter(isSuspect)
    .map((opinion) => ({ ...pickFields(opinion), mistake, oldFixCommit, kind: mistakeKind(opinion) }));
}

/** Reads the hunt of a task from the journal, and returns the suspect to prove. */
export async function loadProofTarget(
  dataDir: string,
  huntTaskId: string,
  oldFixCommit: string,
  name: string | undefined,
): Promise<ProofTarget> {
  const journal = await SqliteOmegaDurableTaskJournalStore.open(join(dataDir, "journal.sqlite"));

  try {
    const records = await journal.list({ taskId: huntTaskId });
    const succeeded = records.filter((record) => record.status === "succeeded");
    const saved = new Map(succeeded.map((record) => [record.stepId, record.result ?? null]));
    const { mistake, opinions } = huntResults(saved, huntTaskId);
    const picked = pickSuspect(opinions, name);

    return { ...pickFields(picked), mistake, oldFixCommit, kind: mistakeKind(picked) };
  } finally {
    journal.close();
  }
}
