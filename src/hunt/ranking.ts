/** Decides which opinions are suspects, and puts them in order. */

import { CONFIDENCES, type Opinion } from "./types.ts";

export const HARMLESS_GROWTH = 1.1;

/** Tells if a place may never end; older saved opinions have no answer, and count as ending. */
function neverEnds(opinion: Opinion): boolean {
  return opinion.stops === false;
}

/** Tells if a place needs a test: the model says so, or its facts show that the input grows or the work never ends. */
export function isSuspect(opinion: Opinion): boolean {
  return opinion.hasMistake || opinion.growth > HARMLESS_GROWTH || neverEnds(opinion);
}

/** Puts sure mistakes first, then places that never end, then the most growth, and cleared places last. */
export function rankOpinions(opinions: readonly Opinion[]): Opinion[] {
  const group = (opinion: Opinion): number => {
    if (opinion.hasMistake) {
      return CONFIDENCES.indexOf(opinion.confidence);
    }

    return isSuspect(opinion) ? CONFIDENCES.length : CONFIDENCES.length + 1;
  };

  return opinions.toSorted(
    (a, b) => group(a) - group(b) || Number(neverEnds(b)) - Number(neverEnds(a)) || b.growth - a.growth,
  );
}
