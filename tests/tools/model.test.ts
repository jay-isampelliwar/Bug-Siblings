import { describe, expect, it } from "vitest";
import { askModel, highestCostUsd, type Model } from "../../src/tools/model.ts";
import type { SpendLedger } from "../../src/tools/spend.ts";

const MODEL: Model = { id: "test/model", inputUsdPerMillion: 1, outputUsdPerMillion: 10, maxOutputTokens: 1000 };
const QUESTION = { system: "s", prompt: "p", schema: { type: "object" } };

/** Creates a ledger that only remembers what was written. */
function fakeLedger(): { ledger: SpendLedger; costs: Map<string, number> } {
  const costs = new Map<string, number>();

  return {
    costs,
    ledger: {
      spentUsd: () => 0,
      reserve: (id, usd) => void costs.set(id, usd),
      settle: (id, usd) => void costs.set(id, usd),
    },
  };
}

/** Asks with a fake server that gives one fixed answer. */
async function askWith(
  status: number,
  body: unknown,
): Promise<{ answer: ReturnType<typeof askModel>; costs: Map<string, number>; requests: RequestInit[] }> {
  const { ledger, costs } = fakeLedger();
  const requests: RequestInit[] = [];

  const fakeFetch: typeof fetch = async (_url, init) => {
    requests.push(init ?? {});

    return new Response(JSON.stringify(body), { status });
  };

  const answer = askModel({ apiKey: "key", ledger, fetch: fakeFetch }, MODEL, QUESTION);
  await answer.catch(() => undefined);

  return { answer, costs, requests };
}

describe("askModel", () => {
  it("returns the text and saves the real cost", async () => {
    const body = { choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { cost: 0.002 } };
    const { answer, costs, requests } = await askWith(200, body);

    expect(await answer).toEqual({ text: "{}", complete: true, costUsd: 0.002 });
    expect([...costs.values()]).toEqual([0.002]);
    expect(JSON.parse(String(requests[0]?.body))).toMatchObject({
      max_tokens: 1000,
      provider: { max_price: { prompt: 1, completion: 10 } },
    });
  });

  it("keeps the highest cost when the real one is not told, and marks a cut answer", async () => {
    const { answer, costs } = await askWith(200, { choices: [{ finish_reason: "length", message: { content: "{" } }] });

    expect((await answer).complete).toBe(false);
    expect([...costs.values()]).toEqual([highestCostUsd(MODEL, QUESTION)]);
  });

  it("throws with the status and counts no cost when the server refuses", async () => {
    const { answer, costs } = await askWith(402, { error: "no credit" });

    await expect(answer).rejects.toThrow(/test\/model answered 402: .*no credit/);
    expect([...costs.values()]).toEqual([0]);
  });

  it.each([
    ["connects again when the request was not sent", "UND_ERR_CONNECT_TIMEOUT", 2],
    ["does not ask twice when the answer was lost, because it may be paid", "ECONNRESET", 1],
  ])("%s", async (_name, code, connections) => {
    const { ledger, costs } = fakeLedger();
    let count = 0;

    const fakeFetch: typeof fetch = async () => {
      count++;

      if (count === 1) {
        throw new TypeError("fetch failed", { cause: { code } });
      }

      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "{}" } }], usage: { cost: 0.001 } });
    };

    const costUsd = await askModel({ apiKey: "key", ledger, fetch: fakeFetch }, MODEL, QUESTION).then(
      (answer) => answer.costUsd,
      (error: Error) => error.message,
    );

    expect(count).toBe(connections);
    expect(costUsd).toEqual(connections === 2 ? 0.001 : "request to OpenRouter failed: fetch failed (ECONNRESET)");
    expect([...costs.values()]).toEqual([connections === 2 ? 0.001 : highestCostUsd(MODEL, QUESTION)]);
  });
});
