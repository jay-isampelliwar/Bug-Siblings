/** The questions of the hunt and the shapes of their answers. */

import { CONFIDENCES } from "./types.ts";

export const MAX_FILES = 6;

export const CHOOSE_PROMPT = `You read one old bug fix of a Python library and plan where to look for the same mistake.

First say in two or three sentences what the mistake was, in a general way that fits other code also.
Then choose the files that most likely have the same mistake in another place, the most likely file first.
You see only the names of classes and functions of each file. Choose at most ${MAX_FILES} files, with their exact paths.`;

export const SEARCH_PROMPT = `You look for one known kind of mistake in one file of a Python library.

An old commit fixed the mistake in one place. Other places that do the same kind of work can still have it.
List every class or function in the file that does the same kind of work as the fixed place. Do not skip any.

For each one, read its code and answer:
- name: the class or function as in the file, such as Name or Class.method.
- protected_in_code: true only when the code, or a function of this library that it calls, has a visible check against this mistake.
  When you only believe that the mistake can not happen there, answer false.
- note: the check that you saw, or why you believe that it is safe or not safe.

A file without any such place gives an empty list.`;

export const DOUBT_PROMPT = `You test a claim about one function of a Python library.

An old commit fixed a mistake in one place. This other function has no visible protection against the same mistake.
Somebody wrote a note about it. Such notes are often wrong, so do not trust it.

Try to find an input that shows the mistake in this function:
1. Think about the exact rules of its input format and of each library function it calls, also the rare rules.
2. Build the worst input that you can, and follow the code with it.
3. Compare what goes in with what comes out or what is used.

Describe the size that comes out or stays in memory for the worst input with two numbers:
- fixed_bytes: bytes that are added once, whatever the size of the input, such as a header.
- bytes_per_input_byte: how many bytes each further input byte gives, for the worst input.
Give the numbers that follow from the rules, also when you think that it is harmless. Use 0 for both when size has no meaning here.

Also say if the work ends:
- stops_on_worst_input: true when the function always ends with the worst input, by returning or by raising an error.
  Answer false when it can run forever, or call itself again and again until Python stops it with RecursionError,
  for example when the input points back to itself.

Set has_mistake to true only when you found such an input, and describe the input in trigger with numbers.
Set it to false when every input is harmless, and say in trigger which worst input you tried.
confidence is high only when you are sure about each rule that you used.`;

export const CHOOSE_SCHEMA = {
  type: "object",
  properties: { mistake: { type: "string" }, files: { type: "array", items: { type: "string" } } },
  required: ["mistake", "files"],
  additionalProperties: false,
};

export const SEARCH_SCHEMA = {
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

export const DOUBT_SCHEMA = {
  type: "object",
  properties: {
    trigger: { type: "string" },
    fixed_bytes: { type: "number" },
    bytes_per_input_byte: { type: "number" },
    stops_on_worst_input: { type: "boolean" },
    has_mistake: { type: "boolean" },
    confidence: { type: "string", enum: CONFIDENCES },
  },
  required: ["trigger", "fixed_bytes", "bytes_per_input_byte", "stops_on_worst_input", "has_mistake", "confidence"],
  additionalProperties: false,
};
