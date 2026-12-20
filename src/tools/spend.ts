/** Spending limit for AI calls, kept in a file so that it also counts calls cut by a crash. */

import { appendFileSync, existsSync, readFileSync } from "node:fs";

export class SpendingLimitError extends Error {
  /** Creates the error with the money already used and the money needed. */
  constructor(spentUsd: number, neededUsd: number, limitUsd: number) {
    super(
      `AI spending limit of $${limitUsd} reached: $${spentUsd.toFixed(4)} used, next call can cost $${neededUsd.toFixed(4)}`,
    );
    this.name = "SpendingLimitError";
  }
}

interface SpendLine {
  readonly id: string;
  readonly usd: number;
}

export interface SpendLedger {
  readonly spentUsd: () => number;
  readonly reserve: (id: string, maxUsd: number) => void;
  readonly settle: (id: string, usd: number) => void;
}

/** Opens the spending file; the last line of each call is its cost. */
export function openLedger(
  path: string,
  limitUsd: number,
): SpendLedger {
  const write = (line: SpendLine): void => appendFileSync(path, `${JSON.stringify(line)}\n`);

  const spentUsd = (): number => {
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    const lines = text.split("\n").filter((line) => line !== "");
    const costs = new Map(lines.map((line) => JSON.parse(line) as SpendLine).map(({ id, usd }) => [id, usd]));

    return [...costs.values()].reduce((total, usd) => total + usd, 0);
  };

  return {
    spentUsd,
    reserve: (id, maxUsd) => {
      const spent = spentUsd();

      if (spent + maxUsd > limitUsd) {
        throw new SpendingLimitError(spent, maxUsd, limitUsd);
      }

      write({ id, usd: maxUsd });
    },
    settle: (id, usd) => write({ id, usd }),
  };
}
