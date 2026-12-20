/** Reads the edits of a model and puts them in the source. */

interface Edit {
  readonly old_text: string;
  readonly new_text: string;
}

/** Reads the edits from the answer, and throws when it has another shape. */
export function parseEdits(text: string): Edit[] {
  const { edits } = JSON.parse(text) as { edits?: unknown };

  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error("the answer has no edits");
  }

  return edits.map((edit: Partial<Edit>) => {
    if (typeof edit.old_text !== "string" || typeof edit.new_text !== "string" || edit.old_text === "") {
      throw new Error("an edit has no old_text or new_text");
    }

    return { old_text: edit.old_text, new_text: edit.new_text };
  });
}

/** Returns the source after all edits, and throws when an old text is not found exactly once. */
export function applyEdits(
  source: string,
  edits: readonly Edit[],
): string {
  return edits.reduce((current, edit) => {
    const count = current.split(edit.old_text).length - 1;

    if (count !== 1) {
      throw new Error(`old_text was found ${count} times, it must be found once: ${edit.old_text.slice(0, 200)}`);
    }

    return current.replace(edit.old_text, () => edit.new_text);
  }, source);
}
