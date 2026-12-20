/** Timestamped `key=value` log lines for the night run. */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  readonly file?: string;
  readonly out?: ((line: string) => void) | null;
  readonly now?: () => Date;
}

/** Returns the value as text, quoted when it has spaces or special characters. */
function formatValue(value: string | number | boolean | null): string {
  const text = String(value);

  return /^[\w./:@+-]+$/.test(text) ? text : JSON.stringify(text);
}

/** Builds one log line with time, level, event and fields. */
export function formatLogLine(
  now: Date,
  level: "info" | "warn",
  event: string,
  fields: LogFields = {},
): string {
  const parts = [now.toISOString(), level.toUpperCase(), `event=${event}`];

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      parts.push(`${key}=${formatValue(value)}`);
    }
  }

  return parts.join(" ");
}

/** Creates a logger that writes each line at once to the file and to stdout. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const now = options.now ?? (() => new Date());
  const out = options.out === undefined ? (line: string) => process.stdout.write(`${line}\n`) : options.out;

  if (options.file) {
    mkdirSync(dirname(options.file), { recursive: true });
  }

  const write = (
    level: "info" | "warn",
    event: string,
    fields?: LogFields,
  ): void => {
    const line = formatLogLine(now(), level, event, fields);

    if (options.file) {
      appendFileSync(options.file, `${line}\n`);
    }

    out?.(line);
  };

  return {
    info: (event, fields) => write("info", event, fields),
    warn: (event, fields) => write("warn", event, fields),
  };
}
