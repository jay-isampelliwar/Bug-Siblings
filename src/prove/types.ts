/** Shapes shared by the parts that write a test for one suspect. */

import type { Model, ModelClient } from "../tools/model.ts";
import type { Sandbox } from "../tools/sandbox.ts";
import type { Logger } from "../utils/log.ts";
import type { MistakeKind } from "./kinds.ts";

export interface ProofTarget {
  readonly name: string;
  readonly file: string;
  readonly trigger: string;
  readonly mistake: string;
  readonly oldFixCommit: string;
  readonly kind: MistakeKind;
}

export interface TestWriterOptions {
  readonly log: Logger;
  readonly client: ModelClient;
  readonly model: Model;
  readonly maxTries: number;
  readonly target: ProofTarget;
  readonly repoDir: string;
  readonly baseRef: string;
  readonly targetPython: string;
  readonly latestPython: string;
  readonly timeoutMs: number;
  readonly proofDir: string;
  readonly sandbox?: Sandbox;
}

export interface RefusedTest {
  readonly code: string;
  readonly reason: string;
  readonly output: string;
}

export interface TestCheck {
  readonly proved: boolean;
  readonly reason: string;
  readonly output: string;
  readonly latest: string;
}
