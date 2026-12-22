/** Our own pytest plugins, which measure the memory of a test run or watch if one function runs. */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "python");

export interface WatchedFunction {
  readonly file: string;
  readonly name: string;
}

export interface PluginRequest {
  readonly measureMemory?: boolean;
  readonly watchFunction?: WatchedFunction;
}

export interface PluginResults {
  readonly memoryGrowthBytes?: number;
  readonly functionCalled?: boolean;
}

/** Returns the text of a file, or an empty text when it was not written. */
function readText(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

/** Returns the pytest arguments and the environment that load the asked plugins, with their files in a folder. */
export function pluginSetup(
  request: PluginRequest,
  dir: string,
): { args: string[]; env: Record<string, string> } {
  const args: string[] = [];
  const env: Record<string, string> = {};

  if (request.measureMemory) {
    args.push("-p", "memory_peak");
    env.MEMORY_PEAK_FILE = join(dir, "memory.txt");
  }

  if (request.watchFunction) {
    args.push("-p", "suspect_called");
    env.SUSPECT_FILE = request.watchFunction.file;
    env.SUSPECT_NAME = request.watchFunction.name;
    env.SUSPECT_CALLED_FILE = join(dir, "called.txt");
  }

  return { args, env: args.length > 0 ? { ...env, PYTHONPATH: PLUGIN_DIR } : env };
}

/** Reads what the asked plugins wrote in the folder. */
export function pluginResults(
  request: PluginRequest,
  dir: string,
): PluginResults {
  const memory = readText(join(dir, "memory.txt"));
  const memoryResult = request.measureMemory && /^\d+$/.test(memory) ? { memoryGrowthBytes: Number(memory) } : {};
  const calledResult = request.watchFunction ? { functionCalled: readText(join(dir, "called.txt")) === "called" } : {};

  return { ...memoryResult, ...calledResult };
}
