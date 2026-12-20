/** Settings of the steps that prove, fix and judge one bug. */

import type { Sandbox } from "../tools/sandbox.ts";
import type { Logger } from "../utils/log.ts";
import type { Fixer } from "./types.ts";

export interface StepOptions {
  readonly log: Logger;
  readonly taskId: string;
  readonly targetDir: string;
  readonly baseRef: string;
  readonly sourceDir: string;
  readonly targetPython: string;
  readonly latestPython: string;
  readonly proof: string;
  readonly timeoutMs: number;
  readonly oldTests: readonly string[];
  readonly oldTestsTimeoutMs: number;
  readonly fixer: Fixer;
  readonly sandbox?: Sandbox;
  readonly delayMs?: number;
}
