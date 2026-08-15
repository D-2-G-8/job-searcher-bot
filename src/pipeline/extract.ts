import { z } from "zod";
import type { Job } from "./types.ts";

export const EXTRACT_MODEL = "claude-opus-5";

export interface MessagesClient {
  messages: {
    parse(params: unknown): Promise<{ parsed_output: unknown; stop_reason: string | null }>;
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
): Promise<string[] | null> {
  let parsed: unknown;
  let stopReason: string | null;

  try {
    const response = await client.messages.parse({
      model: EXTRACT_MODEL,
      // A ceiling, not a spend: thinking is on by default for this model and
      // shares this budget with the output. 8192 could be exhausted by a long
      // posting before the JSON is emitted, producing a truncated response
      // that used to fall through to `null` indistinguishably from any other
      // failure. 32000 gives real headroom; stop_reason is still checked below
      // so a truncation that happens anyway is reported, not swallowed.
      max_tokens: 32000,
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
