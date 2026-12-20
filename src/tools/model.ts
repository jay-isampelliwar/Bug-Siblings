/** One question to an AI model on OpenRouter, with a fixed highest cost. */

import { randomUUID } from "node:crypto";
import type { SpendLedger } from "./spend.ts";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const FEWEST_CHARACTERS_PER_TOKEN = 2;
const TIMEOUT_MS = 300_000;
const MAX_ERROR_LENGTH = 300;
const MAX_CONNECTIONS = 3;
const NOT_SENT_ERRORS = ["UND_ERR_CONNECT_TIMEOUT", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"];

export interface Model {
  readonly id: string;
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly maxOutputTokens: number;
}

export interface Question {
  readonly system: string;
  readonly prompt: string;
  readonly schema: Readonly<Record<string, unknown>>;
}

export interface Answer {
  readonly text: string;
  readonly complete: boolean;
  readonly costUsd: number;
}

export interface ModelClient {
  readonly apiKey: string;
  readonly ledger: SpendLedger;
  readonly fetch?: typeof fetch;
}

interface ChatResponse {
  readonly choices?: readonly { readonly finish_reason?: string; readonly message?: { readonly content?: string | null } }[];
  readonly usage?: { readonly cost?: number };
}

/** Puts a text inside a named tag, so the model can tell the parts from each other. */
export function section(
  name: string,
  text: string,
): string {
  return `<${name}>\n${text}\n</${name}>`;
}

/** Returns the most that one question can cost. */
export function highestCostUsd(
  model: Model,
  question: Question,
): number {
  const characters = question.system.length + question.prompt.length + JSON.stringify(question.schema).length;
  const inputTokens = characters / FEWEST_CHARACTERS_PER_TOKEN;

  return (inputTokens * model.inputUsdPerMillion + model.maxOutputTokens * model.outputUsdPerMillion) / 1_000_000;
}

/** Returns the code of the network problem behind a failed request. */
function networkErrorCode(error: unknown): string {
  const cause = (error as { cause?: { code?: string } }).cause;

  return cause?.code ?? "unknown";
}

/** Sends the request, and connects again when it never reached the server. */
async function send(
  client: ModelClient,
  request: RequestInit,
): Promise<Response> {
  for (let connection = 1; ; connection++) {
    try {
      return await (client.fetch ?? fetch)(OPENROUTER_URL, { ...request, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error) {
      const code = networkErrorCode(error);

      if (connection === MAX_CONNECTIONS || !NOT_SENT_ERRORS.includes(code)) {
        throw new Error(`request to OpenRouter failed: ${(error as Error).message} (${code})`, { cause: error });
      }
    }
  }
}

/** Asks the model, after keeping the highest cost aside, and then saves the real cost. */
export async function askModel(
  client: ModelClient,
  model: Model,
  question: Question,
): Promise<Answer> {
  const callId = randomUUID();
  const reservedUsd = highestCostUsd(model, question);

  client.ledger.reserve(callId, reservedUsd);

  const response = await send(client, {
    method: "POST",
    headers: { Authorization: `Bearer ${client.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: model.id,
      max_tokens: model.maxOutputTokens,
      messages: [
        { role: "system", content: question.system },
        { role: "user", content: question.prompt },
      ],
      provider: {
        require_parameters: true,
        max_price: { prompt: model.inputUsdPerMillion, completion: model.outputUsdPerMillion },
      },
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: question.schema } },
    }),
  });

  if (!response.ok) {
    client.ledger.settle(callId, 0);

    throw new Error(`${model.id} answered ${response.status}: ${(await response.text()).slice(0, MAX_ERROR_LENGTH)}`);
  }

  const body = (await response.json()) as ChatResponse;
  const choice = body.choices?.[0];
  const costUsd = body.usage?.cost ?? reservedUsd;

  client.ledger.settle(callId, costUsd);

  return { text: choice?.message?.content ?? "", complete: choice?.finish_reason === "stop", costUsd };
}
