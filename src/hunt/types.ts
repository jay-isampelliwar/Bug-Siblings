/** Shapes shared by the parts that look for suspects. */

import type { Model, ModelClient } from "../tools/model.ts";
import type { Logger } from "../utils/log.ts";

export const CONFIDENCES = ["high", "medium", "low"] as const;

export interface HunterOptions {
  readonly log: Logger;
  readonly client: ModelClient;
  readonly model: Model;
  readonly repoDir: string;
  readonly baseRef: string;
  readonly sourceDir: string;
  readonly oldFixCommit: string;
}

export interface FileChoice {
  readonly mistake: string;
  readonly files: readonly string[];
}

export interface Place {
  readonly name: string;
  readonly file: string;
  readonly isProtected: boolean;
  readonly note: string;
}

export interface Opinion {
  readonly name: string;
  readonly file: string;
  readonly hasMistake: boolean;
  readonly confidence: (typeof CONFIDENCES)[number];
  readonly trigger: string;
  readonly growth: number;
  readonly stops?: boolean;
}
