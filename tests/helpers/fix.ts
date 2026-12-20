/** Example test results, patches and a fake fixer for tests of the fix steps. */

import type { Fixer, FixRequest } from "../../src/fix/types.ts";

export const PASSES = "exit 0";
export const SHOWS_BUG = `cat > "$report" <<'XML'\n<failure message="Failed: DID NOT RAISE">x</failure>\nXML\nexit 1`;
export const BROKEN = "echo 'no such file'; exit 4";
export const PASSES_WHEN_FIXED = `grep -q limit pypdf/filters.py && exit 0\n${SHOWS_BUG}`;
export const GOOD_PATCH = "--- a/pypdf/filters.py\n+++ b/pypdf/filters.py\n@@ -1 +1 @@\n-old\n+limit\n";
export const BAD_PATCH = GOOD_PATCH.replace("+limit", "+other");

/** Creates a fixer that gives one ready patch in each try, and keeps the requests it got. */
export function fixerWith(...patches: readonly string[]): Fixer & { readonly requests: FixRequest[] } {
  const requests: FixRequest[] = [];

  return {
    maxTries: patches.length,
    requests,
    makeFix: async (request) => {
      requests.push(request);

      return { patch: patches[request.earlierTries.length] ?? "", problem: "", model: "fake", costUsd: 0 };
    },
  };
}
