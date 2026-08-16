import { z } from "zod";
import { canonical } from "../keywords/canonical.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { MessagesClient } from "./extract.ts";
import type { UsageMeter } from "../usage/meter.ts";

export const ADJUDICATE_MODEL = "claude-opus-5";

/** See MAX_TOKENS in extract.ts for why this is 20000, not 8192 or 32000 —
 * a non-streaming request throws above ~21,333 tokens. */
export const MAX_TOKENS = 20000;

const schema = z.object({
  credits: z.array(z.object({ required: z.string(), creditedTo: z.string() })),
});

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      credits: {
        type: "array",
        items: {
          type: "object",
          properties: { required: { type: "string" }, creditedTo: { type: "string" } },
          required: ["required", "creditedTo"],
          additionalProperties: false,
        },
      },
    },
    required: ["credits"],
    additionalProperties: false,
  },
};

/**
 * Decides which unmatched requirement terms are covered by an inventory keyword
 * under a different wording (spec D-1b). The model judges only whether two terms
 * denote the same skill; it never computes a score, and every credit it returns
 * is validated against the inventory before being believed.
 */
export async function adjudicateUnmatched(
  client: MessagesClient,
  unmatched: string[],
  inventory: KeywordInventory,
  reportError?: (message: string) => void,
  meter?: UsageMeter,
): Promise<Map<string, string>> {
  const credits = new Map<string, string>();
  if (unmatched.length === 0) return credits;

  const prompt = [
    "A candidate's resume claims the skills in INVENTORY.",
    "A job posting requires the terms in UNMATCHED, none of which matched the",
    "inventory by exact wording.",
    "",
    "For each UNMATCHED term, decide whether some INVENTORY keyword denotes the",
    "same skill under different wording. Credit it only if a recruiter reading",
    "the resume would agree the candidate has demonstrated that requirement.",
    "",
    "Credit a broader inventory keyword for a narrower requirement only when the",
    "narrower one is genuinely part of it. Do NOT credit a narrower inventory",
    "keyword for a broader requirement: a posting asking for 'API design' is not",
    "covered by 'Claude API', because the resume claims one specific API and the",
    "posting asks about the discipline.",
    "",
    "Omit any term you cannot confidently credit. Omitting is correct and",
    "expected — a wrong credit tells the candidate her resume covers something it",
    "does not, and she will find out in the interview.",
    "",
    `INVENTORY:\n${inventory.all.join("\n")}`,
    "",
    `UNMATCHED:\n${unmatched.join("\n")}`,
  ].join("\n");

  let parsed: unknown;
  let stopReason: string | null;
  try {
    const response = await client.messages.parse({
      model: ADJUDICATE_MODEL,
      // See extract.ts's MAX_TOKENS for why this is 20000: thinking shares
      // this budget by default and a large UNMATCHED batch can exhaust a low
      // ceiling before the JSON is emitted, but a non-streaming request is
      // refused outright above ~21,333 tokens — 32000 crossed that line.
      max_tokens: MAX_TOKENS,
      output_config: { effort: "high", format: FORMAT },
      messages: [{ role: "user", content: prompt }],
    });
    parsed = response.parsed_output;
    stopReason = response.stop_reason;
    // Recorded before stop_reason/schema are checked — a refused or
    // malformed response was still billed.
    meter?.record(ADJUDICATE_MODEL, response.usage);
  } catch (error) {
    // Named, not swallowed — see extract.ts's catch block for why this matters.
    reportError?.(`adjudicate: ${(error as Error).message}`);
    return credits;
  }

  if (stopReason === "max_tokens") {
    // Reported as its own condition rather than folded into the generic
    // empty-credits fallback — see extract.ts.
    reportError?.("adjudicate: response truncated at max_tokens");
    return credits;
  }

  if (stopReason === "refusal") return credits;
  const validated = schema.safeParse(parsed);
  if (!validated.success) return credits;

  const askedAbout = new Map(unmatched.map((t) => [canonical(t), t]));

  for (const credit of validated.data.credits) {
    // The model may not widen the inventory (D-12) nor answer a question that
    // was not asked. Both are silent-inflation routes; both are dropped here.
    const term = askedAbout.get(canonical(credit.required));
    const keyword = inventory.canonicalIndex.get(canonical(credit.creditedTo));
    if (term === undefined || keyword === undefined) continue;
    credits.set(term, keyword);
  }

  return credits;
}
