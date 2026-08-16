import { z } from "zod";
import type { Job } from "./types.ts";
import type { UsageMeter } from "../usage/meter.ts";

export const EXTRACT_MODEL = "claude-opus-5";

/**
 * Bounded on both sides. The floor: thinking is on by default for this model
 * and shares this budget with the output, so a low ceiling (an earlier 8192)
 * can be exhausted by a long posting before the JSON is emitted, producing a
 * truncated response indistinguishable from any other failure.
 *
 * The ceiling: the SDK refuses a NON-STREAMING request outright once
 * `max_tokens` implies a timeout over 10 minutes — see
 * `_calculateNonstreamingTimeout` in `@anthropic-ai/sdk`'s `client.js`, which
 * throws above `600 * 128000 / 3600` ≈ 21,333 tokens. A prior value of 32000
 * crossed that line and made every `extract` call throw before reaching the
 * API. 20000 sits under the ceiling with margin and is still well above 8192.
 * Raising this further requires switching `messages.parse()` to a streaming
 * call with manual schema validation, not just a bigger number here.
 */
export const MAX_TOKENS = 20000;

export interface MessagesClient {
  messages: {
    parse(
      params: unknown,
    ): Promise<{ parsed_output: unknown; stop_reason: string | null; usage?: unknown }>;
  };
}

const schema = z.object({ keywords: z.array(z.string()) });

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: { keywords: { type: "array", items: { type: "string" } } },
    required: ["keywords"],
    additionalProperties: false,
  },
};

const PROMPT = [
  "Extract the skills, technologies and practices this posting REQUIRES of a",
  "candidate — the terms an applicant tracking system would match a resume",
  "against.",
  "",
  "Include: named technologies, languages, tools, platforms, methodologies, and",
  "named practices (for example: incident response, code review, mentoring).",
  "Include seniority and role terms the posting demands (for example: tech lead,",
  "full-stack).",
  "",
  "Exclude: company values, culture statements, mission language, benefits, and",
  "anything about how the team feels. Exclude generic verbs.",
  "",
  "Copy each term EXACTLY as the posting writes it. Do not translate, expand an",
  "acronym, or normalise the spelling — a term that does not appear verbatim in",
  "the posting is discarded.",
].join("\n");

export async function extractRequirements(
  client: MessagesClient,
  job: Job,
  reportError?: (message: string) => void,
  meter?: UsageMeter,
): Promise<string[] | null> {
  let parsed: unknown;
  let stopReason: string | null;

  try {
    const response = await client.messages.parse({
      model: EXTRACT_MODEL,
      // See MAX_TOKENS above for why this is 20000 and not 8192 or 32000.
      max_tokens: MAX_TOKENS,
      output_config: { effort: "high", format: FORMAT },
      messages: [
        {
          role: "user",
          content: `${PROMPT}\n\nPOSTING TITLE: ${job.title}\n\nPOSTING TEXT:\n${job.text}`,
        },
      ],
    });
    parsed = response.parsed_output;
    stopReason = response.stop_reason;
    // Recorded here, before stop_reason/schema are even checked below: a
    // refused or truncated response was still billed, and the meter must
    // count it whether or not the parsed output ends up rejected.
    meter?.record(EXTRACT_MODEL, response.usage);
  } catch (error) {
    // A bare catch used to collapse a 401, a 429, a 404 on a wrong model id and
    // a network failure into the same anonymous unscored count. Naming the
    // message here is what lets the owner act on it instead of guessing.
    reportError?.(`extract: ${(error as Error).message}`);
    return null;
  }

  if (stopReason === "max_tokens") {
    // Reported as its own condition, not folded into the generic null: this is
    // a truncated response, not a rejected or malformed one, and it means the
    // budget above needs raising further rather than the prompt needing a fix.
    reportError?.("extract: response truncated at max_tokens");
    return null;
  }

  if (stopReason === "refusal") return null;
  const validated = schema.safeParse(parsed);
  if (!validated.success) return null;

  // D-4a: a requirement the owner is told she is missing must be one the
  // posting actually used. Anything not locatable in the text is dropped.
  //
  // Canonicalising the whole posting into one contiguous string (as
  // `canonical()` does) and testing substring containment has no word
  // boundaries: two adjacent words can spell a keyword the posting never
  // contained (e.g. "strong opinions" contains "Go" as a substring). This
  // matters most for exactly the short, single-word terms a model is most
  // likely to hallucinate. Canonicalise while preserving word boundaries —
  // lowercase, split on non-alphanumerics, rejoin with single spaces, pad
  // with a leading/trailing space — and test containment on that spaced
  // form instead, so a match only counts across whole word boundaries.
  const spaced = (s: string) =>
    ` ${s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ")} `;

  const haystack = spaced(job.text);
  return validated.data.keywords.filter((k) => {
    const key = spaced(k);
    return key.trim() !== "" && haystack.includes(key);
  });
}
