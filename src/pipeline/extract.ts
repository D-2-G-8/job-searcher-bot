import { z } from "zod";
import { canonical } from "../keywords/canonical.ts";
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
): Promise<string[] | null> {
  let parsed: unknown;
  let stopReason: string | null;

  try {
    const response = await client.messages.parse({
      model: EXTRACT_MODEL,
      max_tokens: 8192,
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
  } catch {
    return null;
  }

  if (stopReason === "refusal") return null;
  const validated = schema.safeParse(parsed);
  if (!validated.success) return null;

  // D-4a: a requirement the owner is told she is missing must be one the
  // posting actually used. Anything not locatable in the text is dropped.
  const haystack = canonical(job.text);
  return validated.data.keywords.filter((k) => {
    const key = canonical(k);
    return key !== "" && haystack.includes(key);
  });
}
