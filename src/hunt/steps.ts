/** Looks for the mistake of an old fix in other places; what it finds is only an opinion until a test proves it. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue, OmegaDurableTaskStepDefinition } from "@future-agi/omega-core";
import { checkoutClean, filesOfCommit, showCommit } from "../tools/git.ts";
import { askModel, type Question } from "../tools/model.ts";
import { definitionOf, outline } from "../utils/outline.ts";
import { section } from "../utils/text.ts";
import { addNamesakes, parseDoubt, parseFileChoice, parsePlaces } from "./answers.ts";
import { CHOOSE_PROMPT, CHOOSE_SCHEMA, DOUBT_PROMPT, DOUBT_SCHEMA, SEARCH_PROMPT, SEARCH_SCHEMA } from "./prompts.ts";
import { isSuspect, rankOpinions } from "./ranking.ts";
import { fixedNames, readSources } from "./sources.ts";
import type { FileChoice, HunterOptions, Place } from "./types.ts";

const MAX_DOUBTS = 20;

type PriorResults = Readonly<Record<string, JsonValue>>;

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
          stops: opinion.stops ?? "unknown",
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
