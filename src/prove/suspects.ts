/** Reads a suspect from a hunt that was saved in the journal. */

import { join } from "node:path";
import { SqliteOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { isSuspect } from "../hunt/ranking.ts";
import type { Opinion } from "../hunt/types.ts";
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
    const saved = new Map(records.filter((record) => record.status === "succeeded").map((r) => [r.stepId, r.result]));
    const { opinions } = (saved.get("doubt_places") ?? {}) as { opinions?: Opinion[] };
    const { mistake } = (saved.get("choose_files") ?? {}) as { mistake?: string };

    if (opinions === undefined || mistake === undefined) {
      throw new Error(`the hunt ${huntTaskId} is not finished, run npm run start:hunter first`);
    }

    const { name: picked, file, trigger } = pickSuspect(opinions, name);

    return { name: picked, file, trigger, mistake, oldFixCommit };
  } finally {
    journal.close();
  }
}
