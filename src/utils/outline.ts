/** Finds classes and functions in Python code by their names and spaces. */

const DEFINITION = /^([ \t]*)(?:class|def|async[ \t]+def)[ \t]+(\w+)/;

/** Returns the class and function lines of a source, with their spaces, so that the nesting is seen. */
export function outline(source: string): string {
  return source
    .split("\n")
    .filter((line) => DEFINITION.test(line))
    .map((line) => line.trimEnd())
    .join("\n");
}

/** Returns the lines of one class or function, from its name to the next line with the same or fewer spaces. */
function block(
  lines: readonly string[],
  name: string,
): string[] | null {
  const start = lines.findIndex((line) => DEFINITION.exec(line)?.[2] === name);

  if (start === -1) {
    return null;
  }

  const indent = DEFINITION.exec(lines[start] ?? "")?.[1]?.length ?? 0;
  const isOutside = (line: string): boolean => line.trim() !== "" && line.search(/\S/) <= indent && !/^\s*[)\]#]/.test(line);
  const length = lines.slice(start + 1).findIndex(isOutside);

  return length === -1 ? lines.slice(start) : lines.slice(start, start + 1 + length);
}

/** Returns the code of a dotted name, such as `Class.method`, or null when it is not in the source. */
export function definitionOf(
  source: string,
  name: string,
): string | null {
  const lines = name
    .split(".")
    .reduce<string[] | null>((outer, part) => outer && block(outer, part), source.split("\n"));

  return lines && lines.join("\n").trimEnd();
}

interface Definition {
  readonly name: string;
  readonly indent: number;
  readonly line: number;
}

/** Returns every class and function with its dotted name, its spaces and its line number. */
function definitions(source: string): Definition[] {
  const outer: Definition[] = [];

  return source.split("\n").flatMap((text, index) => {
    const match = DEFINITION.exec(text);

    if (match === null) {
      return [];
    }

    const indent = match[1]?.length ?? 0;

    while (outer.length > 0 && (outer.at(-1)?.indent ?? 0) >= indent) {
      outer.pop();
    }

    const name = [outer.at(-1)?.name, match[2]].filter((part) => part !== undefined).join(".");
    const definition = { name, indent, line: index + 1 };
    outer.push(definition);

    return [definition];
  });
}

/** Returns the dotted names of the innermost classes or functions that hold the given line numbers. */
export function namesAtLines(
  source: string,
  lines: readonly number[],
): string[] {
  const all = definitions(source);
  const texts = source.split("\n");

  const names = lines.map((line) => {
    const indent = (texts[line - 1] ?? "").search(/[^\s)\]}]/);

    return all.findLast((found) => found.line === line || (found.line < line && found.indent < indent))?.name;
  });

  return [...new Set(names.filter((name) => name !== undefined))];
}

/** Returns the dotted names whose last part is one of the given short names. */
export function namesEndingWith(
  source: string,
  shortNames: readonly string[],
): string[] {
  const names = definitions(source).map((definition) => definition.name);

  return [...new Set(names)].filter((name) => shortNames.includes(name.split(".").at(-1) ?? ""));
}
