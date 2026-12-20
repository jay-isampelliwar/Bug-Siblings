/** Example code and answers for tests of the hunt. */

export const FILTERS = "class LZW:\n    def decode(self):\n        pass\n\nclass Other:\n    def decode(self):\n        pass\n";

/** Creates one place as the model answers it. */
export function place(
  name: string,
  isProtected: boolean,
): Record<string, unknown> {
  return { name, protected_in_code: isProtected, note: `note about ${name}` };
}
