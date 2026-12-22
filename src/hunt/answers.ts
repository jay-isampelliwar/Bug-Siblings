/** Reads the answers of the model, and drops what does not match the code. */

import { definitionOf, namesEndingWith } from "../utils/outline.ts";
import { MAX_FILES } from "./prompts.ts";
import { fixedNames } from "./sources.ts";
import { CONFIDENCES, type FileChoice, type Opinion, type Place } from "./types.ts";

const LARGE_INPUT_BYTES = 1_000_000;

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

/** Returns how many times an input of one megabyte grows, so that a fixed header does not count as growth. */
export function growthOfLargeInput(
  fixedBytes: number,
  bytesPerInputByte: number,
): number {
  return (fixedBytes + bytesPerInputByte * LARGE_INPUT_BYTES) / LARGE_INPUT_BYTES;
}

/** Reads the second opinion about one place. */
export function parseDoubt(
  text: string,
  place: Place,
): Opinion {
  const answer = JSON.parse(text) as Readonly<Record<string, unknown>>;
  const { trigger, fixed_bytes: fixedBytes, bytes_per_input_byte: perByte, has_mistake: hasMistake } = answer;
  const stops = answer.stops_on_worst_input;
  const confidence = CONFIDENCES.find((name) => name === answer.confidence);

  if (
    typeof trigger !== "string" ||
    typeof fixedBytes !== "number" ||
    typeof perByte !== "number" ||
    typeof stops !== "boolean" ||
    typeof hasMistake !== "boolean" ||
    confidence === undefined
  ) {
    throw new Error("the answer has no trigger, sizes, stops_on_worst_input, has_mistake or confidence");
  }

  const growth = growthOfLargeInput(fixedBytes, perByte);

  return { name: place.name, file: place.file, hasMistake, confidence, trigger, growth, stops };
}
