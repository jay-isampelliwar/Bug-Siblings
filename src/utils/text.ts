/** Small helpers for texts. */

/** Puts a text inside a named tag, so the model can tell the parts from each other. */
export function section(
  name: string,
  text: string,
): string {
  return `<${name}>\n${text}\n</${name}>`;
}
