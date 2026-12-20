/** Decides which opinions are suspects, and puts them in order. */

import { CONFIDENCES, type Opinion } from "./types.ts";

const HARMLESS_GROWTH = 1.1;

/** Tells if a place needs a test: the model says so, or its own number shows that the input can grow. */
export function isSuspect(opinion: Opinion): boolean {
  return opinion.hasMistake || opinion.growth > HARMLESS_GROWTH;
}

/** Puts sure mistakes first, then the places where the input grows most, and cleared places at the end. */
export function rankOpinions(opinions: readonly Opinion[]): Opinion[] {
  const group = (opinion: Opinion): number => {
    if (opinion.hasMistake) {
      return CONFIDENCES.indexOf(opinion.confidence);
    }

    return isSuspect(opinion) ? CONFIDENCES.length : CONFIDENCES.length + 1;
  };

  return opinions.toSorted((a, b) => group(a) - group(b) || b.growth - a.growth);
}
