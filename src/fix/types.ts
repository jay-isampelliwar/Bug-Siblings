/** Shapes shared by the parts that fix one bug. */

export interface EarlierTry {
  readonly patch: string;
  readonly reason: string;
  readonly output: string;
}

export interface FixRequest {
  readonly proof: string;
  readonly failure: string;
  readonly earlierTries: readonly EarlierTry[];
}

export interface FixResult {
  readonly patch: string;
  readonly problem: string;
  readonly model: string;
  readonly costUsd: number;
}

export interface Fixer {
  readonly maxTries: number;
  readonly makeFix: (request: FixRequest) => Promise<FixResult>;
}

export interface Suspect {
  readonly name: string;
  readonly file: string;
  readonly oldFixCommit: string;
}
