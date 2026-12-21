/** Builds the real parts of the night run, and starts it under the lock. */

import { join } from "node:path";
import { aiFixer } from "../fix/fixer.ts";
import { createSteps } from "../fix/steps.ts";
import { createHuntSteps } from "../hunt/steps.ts";
import {
  DEFAULT_OLD_FIX,
  DEFAULT_RUN_ID,
  FIXER_MODELS,
  HAIKU,
  TEST_WRITER_TRIES,
  modelClient,
} from "../jobs.ts";
import { DEFAULT_STEP_DELAY_MS } from "../pipeline/fake-steps.ts";
import { withLockAndJournal } from "../pipeline/start.ts";
import { createTestWriterSteps } from "../prove/steps.ts";
import { nonNegativeInt, targetSettings, type MainEnv } from "../settings.ts";
import type { Logger } from "../utils/log.ts";
import { runNight, type NightParts, type NightResult } from "./run.ts";

const DEFAULT_MAX_SUSPECTS = 1;

/** Runs the night on the target repository, and throws when no target is given. */
export async function startNight(
  env: MainEnv,
  dataDir: string,
  log: Logger,
): Promise<NightResult> {
  const target = targetSettings(env);

  if (target === null) {
    throw new Error("TARGET_REPO_DIR is not set, the night job needs a target repository");
  }

  const client = modelClient(env, dataDir);
  const oldFixCommit = env.BUG_SIBLINGS_OLD_FIX || DEFAULT_OLD_FIX;
  const delayMs = nonNegativeInt(env.BUG_SIBLINGS_STEP_DELAY_MS, DEFAULT_STEP_DELAY_MS);
  const repo = { repoDir: target.targetDir, baseRef: target.baseRef, sourceDir: target.sourceDir };

  const parts: NightParts = {
    huntSteps: () => createHuntSteps({ ...repo, log, client, model: HAIKU, oldFixCommit }),
    proveSteps: (suspect, proofDir) =>
      createTestWriterSteps({
        ...target,
        ...repo,
        log,
        client,
        model: HAIKU,
        maxTries: TEST_WRITER_TRIES,
        target: suspect,
        proofDir,
      }),
    fixSteps: (suspect, proof, taskId) => {
      const fixer = aiFixer({ ...repo, client, models: FIXER_MODELS, suspect });

      return createSteps({ ...target, log, taskId, delayMs, proof, fixer });
    },
  };

  return withLockAndJournal(dataDir, log, (journal) =>
    runNight({
      journal,
      log,
      runId: env.BUG_SIBLINGS_TASK_ID || DEFAULT_RUN_ID,
      oldFixCommit,
      maxSuspects: nonNegativeInt(env.BUG_SIBLINGS_MAX_SUSPECTS, DEFAULT_MAX_SUSPECTS),
      proofRoot: join(dataDir, "proofs"),
      parts,
    }),
  );
}
