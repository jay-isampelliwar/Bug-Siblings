/** Looks for the mistake of an old fix in other places; what it finds is only an opinion until a test proves it. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { checkoutClean, fileAt, filesOfCommit, linesChangedBy, listFiles, showCommit } from "./tools/git.ts";
import { askModel, type Model, type ModelClient, type Question } from "./tools/model.ts";
import type { Logger } from "./utils/log.ts";
import { definitionOf, namesAtLines, namesEndingWith, outline } from "./utils/outline.ts";
import { section } from "./utils/text.ts";

const MAX_FILES = 6;
const MAX_DOUBTS = 20;
const HARMLESS_GROWTH = 1.1;
const MAX_FILE_CHARACTERS = 250_000;
const CONFIDENCES = ["high", "medium", "low"] as const;

type PriorResults = Readonly<Record<string, JsonValue>>;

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
}

const CHOOSE_PROMPT = `You read one old bug fix of a Python library and plan where to look for the same mistake.

First say in two or three sentences what the mistake was, in a general way that fits other code also.
Then choose the files that most likely have the same mistake in another place, the most likely file first.
You see only the names of classes and functions of each file. Choose at most ${MAX_FILES} files, with their exact paths.`;

const SEARCH_PROMPT = `You look for one known kind of mistake in one file of a Python library.

An old commit fixed the mistake in one place. Other places that do the same kind of work can still have it.
List every class or function in the file that does the same kind of work as the fixed place. Do not skip any.

For each one, read its code and answer:
- name: the class or function as in the file, such as Name or Class.method.
- protected_in_code: true only when the code, or a function of this library that it calls, has a visible check against this mistake.
  When you only believe that the mistake can not happen there, answer false.
- note: the check that you saw, or why you believe that it is safe or not safe.

A file without any such place gives an empty list.`;

const DOUBT_PROMPT = `You test a claim about one function of a Python library.

An old commit fixed a mistake in one place. This other function has no visible protection against the same mistake.
Somebody wrote a note about it. Such notes are often wrong, so do not trust it.

Try to find an input that shows the mistake in this function:
1. Think about the exact rules of its input format and of each library function it calls, also the rare rules.
2. Build the worst input that you can, and follow the code with it.
3. Compare what goes in with what comes out or what is used.

growth is the biggest size that comes out or stays in memory, divided by the size of the input, for the worst input.
Give the number that follows from the rules, also when you think that it is harmless. Use 0 when size has no meaning here.

Set has_mistake to true only when you found such an input, and describe the input in trigger with numbers.
Set it to false when every input is harmless, and say in trigger which worst input you tried.
confidence is high only when you are sure about each rule that you used.`;

const CHOOSE_SCHEMA = {
  type: "object",
  properties: { mistake: { type: "string" }, files: { type: "array", items: { type: "string" } } },
  required: ["mistake", "files"],
  additionalProperties: false,
};

const SEARCH_SCHEMA = {
  type: "object",
  properties: {
    places: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, protected_in_code: { type: "boolean" }, note: { type: "string" } },
        required: ["name", "protected_in_code", "note"],
        additionalProperties: false,
      },
    },
  },
  required: ["places"],
  additionalProperties: false,
};

const DOUBT_SCHEMA = {
  type: "object",
  properties: {
    trigger: { type: "string" },
    growth: { type: "number" },
    has_mistake: { type: "boolean" },
    confidence: { type: "string", enum: CONFIDENCES },
  },
  required: ["trigger", "growth", "has_mistake", "confidence"],
  additionalProperties: false,
};

/** Reads the files to search; files of the old fix come first, and unknown paths are dropped. */
export function parseFileChoice(
  text: string,
  fixedFiles: readonly string[],
  allFiles: readonly string[],
): FileChoice {
  const { mistake, files } = JSON.parse(text) as { mistake?: unknown; files?: unknown };

  if (typeof mistake !== "string" || mistake === "" || !Array.isArray(files)) {
    throw new Error("the answer has no mistake or no files");
  }

  const known = [...new Set([...fixedFiles, ...files])].filter((file) => allFiles.includes(file));

  return { mistake, files: known.slice(0, MAX_FILES) };
}

/** Reads the places of one file, and drops repeated names and names that are not in its code. */
export function parsePlaces(
  text: string,
  file: string,
  source: string,
): Place[] {
  const { places } = JSON.parse(text) as { places?: unknown };

  if (!Array.isArray(places)) {
    throw new Error("the answer has no places");
  }

  const found = (places as { name?: string; protected_in_code?: boolean; note?: string }[])
    .filter(({ name = "" }) => definitionOf(source, name) !== null)
    .map(({ name = "", protected_in_code: isProtected = false, note = "" }) => ({ name, file, isProtected, note }));

  return [...new Map(found.map((place) => [place.name, place])).values()];
}

/** Adds the functions that share a name with a fixed one and were not listed, and puts them first. */
export function addNamesakes(
  listed: readonly Place[],
  file: string,
  source: string,
  fixedNames: readonly string[],
): Place[] {
  const shortNames = fixedNames.map((name) => name.split(".").at(-1) ?? "").filter((name) => !name.startsWith("__"));
  const known = new Set(listed.map((place) => place.name));

  const missing = namesEndingWith(source, shortNames)
    .filter((name) => !known.has(name) && !fixedNames.includes(name))
    .map((name) => ({ name, file, isProtected: false, note: "It has the same name as a fixed function." }));

  return [...missing, ...listed];
}

/** Reads the second opinion about one place. */
export function parseDoubt(
  text: string,
  place: Place,
): Opinion {
  const answer = JSON.parse(text) as Readonly<Record<string, unknown>>;
  const { trigger, growth, has_mistake: hasMistake } = answer;
  const confidence = CONFIDENCES.find((name) => name === answer.confidence);

  if (
    typeof trigger !== "string" ||
    typeof growth !== "number" ||
    typeof hasMistake !== "boolean" ||
    confidence === undefined
  ) {
    throw new Error("the answer has no trigger, growth, has_mistake or confidence");
  }

  return { name: place.name, file: place.file, hasMistake, confidence, trigger, growth };
}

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

/** Returns all Python files that are small enough for one cheap question, with their source. */
function readSources(options: HunterOptions): Map<string, string> {
  const files = listFiles(options.repoDir, options.sourceDir).filter((file) => file.endsWith(".py"));
  const sources = files.map((file) => [file, readFileSync(join(options.repoDir, file), "utf8")] as const);

  return new Map(sources.filter(([, source]) => source.length <= MAX_FILE_CHARACTERS));
}

/** Returns the cost of several answers together. */
function totalCost(answers: readonly { readonly costUsd: number }[]): number {
  return answers.reduce((total, answer) => total + answer.costUsd, 0);
}

/** Asks the question and returns the text and its cost, and throws when the answer was cut. */
async function askFully(
  options: HunterOptions,
  question: Question,
): Promise<{ text: string; costUsd: number }> {
  const answer = await askModel(options.client, options.model, question);

  if (!answer.complete) {
    throw new Error("the answer of the model was cut before its end");
  }

  return answer;
}

/** Creates `choose_files`, which names the mistake of the old fix and the files to search. */
function createChooseFilesStep(options: HunterOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "choose_files",
    stepKind: "activity",
    handler: async () => {
      options.log.info("step_run", { step: "choose_files", old_fix: options.oldFixCommit });
      checkoutClean(options.repoDir, options.baseRef);

      const sources = readSources(options);
      const outlines = [...sources].map(([file, source]) => `${file}\n${outline(source)}`);

      const { text, costUsd } = await askFully(options, {
        system: CHOOSE_PROMPT,
        prompt: [
          section("old_fix", showCommit(options.repoDir, options.oldFixCommit, options.sourceDir)),
          section("files", outlines.join("\n\n")),
        ].join("\n\n"),
        schema: CHOOSE_SCHEMA,
      });

      const fixedFiles = filesOfCommit(options.repoDir, options.oldFixCommit);
      const { mistake, files } = parseFileChoice(text, fixedFiles, [...sources.keys()]);
      options.log.info("step_done", { step: "choose_files", cost_usd: costUsd, mistake, files: files.join(",") });

      return { result: { mistake, files: [...files] } };
    },
  };
}

/** Returns the names of all classes and functions that the old fix changed. */
function fixedNames(options: HunterOptions): string[] {
  const { repoDir, oldFixCommit, sourceDir } = options;
  const files = filesOfCommit(repoDir, oldFixCommit).filter((file) => file.startsWith(`${sourceDir}/`));

  return files.flatMap((file) =>
    namesAtLines(fileAt(repoDir, oldFixCommit, file), linesChangedBy(repoDir, oldFixCommit, file)),
  );
}

/** Returns the mistake and the files that `choose_files` saved. */
function savedChoice(priorResults: PriorResults): FileChoice {
  return priorResults.choose_files as unknown as FileChoice;
}

/** Creates `list_places`, which reads each chosen file and lists the places that do the same kind of work. */
function createListPlacesStep(options: HunterOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "list_places",
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const { mistake, files } = savedChoice(priorResults);
      options.log.info("step_run", { step: "list_places", files: files.length });
      checkoutClean(options.repoDir, options.baseRef);

      const oldFix = showCommit(options.repoDir, options.oldFixCommit, options.sourceDir);
      const fixed = fixedNames(options);
      const sources = files.map((file) => ({ file, source: readFileSync(join(options.repoDir, file), "utf8") }));

      const answers = await Promise.all(
        sources.map(async ({ file, source }) => {
          const { text, costUsd } = await askFully(options, {
            system: SEARCH_PROMPT,
            prompt: [
              section("mistake", mistake),
              section("old_fix", oldFix),
              section("file", source),
              `List the places in ${file}.`,
            ].join("\n\n"),
            schema: SEARCH_SCHEMA,
          });

          return { costUsd, places: addNamesakes(parsePlaces(text, file, source), file, source, fixed) };
        }),
      );

      const places = answers.flatMap((answer) => answer.places);

      for (const { name, file, isProtected, note } of places) {
        options.log.info("place", { name, file, protected: isProtected, note });
      }

      options.log.info("step_done", {
        step: "list_places",
        cost_usd: totalCost(answers),
        places: places.length,
        not_protected: places.filter((place) => !place.isProtected).length,
      });

      return { result: { places: places as unknown as JsonValue } };
    },
  };
}

/** Creates `doubt_places`, which looks again at each place without protection and tries to break it. */
function createDoubtPlacesStep(options: HunterOptions): OmegaDurableTaskStepDefinition {
  return {
    stepId: "doubt_places",
    stepKind: "activity",
    handler: async ({ priorResults }) => {
      const { mistake } = savedChoice(priorResults);
      const { places } = priorResults.list_places as unknown as { places: readonly Place[] };
      const notProtected = places.filter((place) => !place.isProtected);
      const open = notProtected.slice(0, MAX_DOUBTS);
      const skipped = notProtected.length - open.length;
      options.log.info("step_run", { step: "doubt_places", places: open.length, skipped });
      checkoutClean(options.repoDir, options.baseRef);

      const answers = await Promise.all(
        open.map(async (place) => {
          const source = readFileSync(join(options.repoDir, place.file), "utf8");

          const { text, costUsd } = await askFully(options, {
            system: DOUBT_PROMPT,
            prompt: [
              section("mistake", mistake),
              section("code", definitionOf(source, place.name) ?? ""),
              section("note", place.note),
              `Test ${place.name} in ${place.file}.`,
            ].join("\n\n"),
            schema: DOUBT_SCHEMA,
          });

          return { costUsd, opinion: parseDoubt(text, place) };
        }),
      );

      const opinions = rankOpinions(answers.map((answer) => answer.opinion));
      const suspects = opinions.filter(isSuspect).length;
      options.log.info("step_done", { step: "doubt_places", cost_usd: totalCost(answers), suspects });

      opinions.forEach((opinion, index) =>
        options.log.info(isSuspect(opinion) ? "suspect" : "cleared", {
          rank: index + 1,
          name: opinion.name,
          file: opinion.file,
          growth: opinion.growth,
          model_says_mistake: opinion.hasMistake,
          confidence: opinion.confidence,
          trigger: opinion.trigger,
        }),
      );

      return { result: { opinions: opinions as unknown as JsonValue } };
    },
  };
}

/** Creates the steps that go from one old fix to a ranked list of suspects. */
export function createHuntSteps(options: HunterOptions): OmegaDurableTaskStepDefinition[] {
  return [createChooseFilesStep(options), createListPlacesStep(options), createDoubtPlacesStep(options)];
}
