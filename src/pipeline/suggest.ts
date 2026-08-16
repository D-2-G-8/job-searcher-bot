import { z } from "zod";
import type { MessagesClient } from "./extract.ts";
import type { Gap } from "./gaps.ts";
import type { ExperienceBullet, Lang } from "../profile/types.ts";
import type { UsageMeter } from "../usage/meter.ts";

export const SUGGEST_MODEL = "claude-opus-5";

/** See MAX_TOKENS in extract.ts for why this is 20000, not 8192 or 32000 —
 * a non-streaming request throws above ~21,333 tokens. */
export const MAX_TOKENS = 20000;

export type Verdict = "covered" | "unclear" | "absent";

export interface Suggestion {
  keyword: string;
  verdict: Verdict;
  /** Proposed resume wording. Always null unless the verdict is "covered". */
  wording: string | null;
  /** A verbatim fragment of the experience bullet the wording draws on. */
  fromBullet: string | null;
}

const schema = z.object({
  suggestions: z.array(
    z.object({
      keyword: z.string(),
      verdict: z.enum(["covered", "unclear", "absent"]),
      wording: z.string().nullable(),
      fromBullet: z.string().nullable(),
    }),
  ),
});

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      suggestions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            keyword: { type: "string" },
            verdict: { type: "string", enum: ["covered", "unclear", "absent"] },
            wording: { type: ["string", "null"] },
            fromBullet: { type: ["string", "null"] },
          },
          required: ["keyword", "verdict", "wording", "fromBullet"],
          additionalProperties: false,
        },
      },
    },
    required: ["suggestions"],
    additionalProperties: false,
  },
};

/** Word-boundary containment, same form as the D-4a locatability filter. */
function spaced(s: string): string {
  return ` ${s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;
}

function buildPrompt(gaps: Gap[], bullets: ExperienceBullet[], language: Lang): string {
  const experience = bullets
    .map((b) => `- [${b.company}] ${language === "ru" ? b.ru : b.en}`)
    .join("\n");

  return [
    "A candidate's resume is missing the keywords in GAPS — job postings asked",
    "for them and her resume does not contain the words.",
    "",
    "For each gap decide, using EXPERIENCE alone:",
    "",
    '- "covered" — her experience clearly shows she has done this; she simply did',
    "  not use the posting's word for it. Give wording she could add to her",
    "  resume, and quote the fragment of the experience bullet it is drawn from.",
    '- "unclear" — the experience neither shows nor rules it out. No wording.',
    '- "absent" — nothing in her experience supports it. No wording.',
    "",
    '"absent" is a correct and expected answer. Do NOT reach for a form of words',
    "when the experience does not support one. She will paste what you write into",
    "a resume and defend it in an interview: a sentence she cannot back is worse",
    "for her than an honest gap, which at least tells her what to go and learn.",
    "",
    "The fragment you quote in fromBullet must appear VERBATIM in one of the",
    "EXPERIENCE lines. A suggestion whose quote cannot be found there is discarded.",
    "",
    `Write the wording in ${language === "ru" ? "Russian" : "English"}.`,
    "",
    `EXPERIENCE:\n${experience}`,
    "",
    `GAPS:\n${gaps.map((g) => `- ${g.keyword} (${g.postings} postings)`).join("\n")}`,
  ].join("\n");
}

/**
 * Spec D-13: a `covered` suggestion becomes a sentence she pastes into her
 * resume and defends in an interview, so every one must cite a real
 * experience bullet — and the citation is validated here, not trusted from
 * the model. Same discipline as D-4a's locatability filter on postings and
 * the adjudicator's credit validation against the inventory, applied to text
 * she may act on rather than a number she could re-measure.
 *
 * Per D-14 "absent" is a correct answer, not a failure to route around.
 * Per D-15 nothing here writes to any file — the bot proposes, she decides.
 */
export async function suggestForGaps(
  client: MessagesClient,
  gaps: Gap[],
  bullets: ExperienceBullet[],
  language: Lang,
  meter?: UsageMeter,
): Promise<Suggestion[]> {
  if (gaps.length === 0) return [];

  let parsed: unknown;
  let stopReason: string | null;
  try {
    const response = await client.messages.parse({
      model: SUGGEST_MODEL,
      // See extract.ts's MAX_TOKENS: a non-streaming request is refused
      // outright above ~21,333 tokens, so this stays at 20000, not 32000.
      max_tokens: MAX_TOKENS,
      output_config: { effort: "high", format: FORMAT },
      messages: [{ role: "user", content: buildPrompt(gaps, bullets, language) }],
    });
    parsed = response.parsed_output;
    stopReason = response.stop_reason;
    // Recorded before stop_reason/schema are checked — a refused or
    // malformed response was still billed.
    meter?.record(SUGGEST_MODEL, response.usage);
  } catch {
    return [];
  }

  if (stopReason === "refusal") return [];
  const validated = schema.safeParse(parsed);
  if (!validated.success) return [];

  const asked = new Set(gaps.map((g) => g.keyword.toLowerCase()));
  const haystacks = bullets.map((b) => spaced(language === "ru" ? b.ru : b.en));

  return validated.data.suggestions.flatMap((s): Suggestion[] => {
    // The model may only answer about gaps that were actually asked.
    if (!asked.has(s.keyword.toLowerCase())) return [];

    if (s.verdict === "absent") {
      // Strip any wording the model supplied anyway (D-14).
      return [{ keyword: s.keyword, verdict: "absent", wording: null, fromBullet: null }];
    }

    if (s.verdict === "covered") {
      // D-13: a claim the owner may paste into her resume must cite real
      // experience. An uncited or unlocatable citation is not a weaker
      // suggestion — it is an invented one, so hand the judgement back to her.
      const quote = s.fromBullet;
      const grounded =
        s.wording !== null &&
        quote !== null &&
        quote.trim() !== "" &&
        haystacks.some((h) => h.includes(spaced(quote)));

      if (grounded) {
        return [{ keyword: s.keyword, verdict: "covered", wording: s.wording, fromBullet: quote }];
      }
      return [{ keyword: s.keyword, verdict: "unclear", wording: null, fromBullet: null }];
    }

    return [{ keyword: s.keyword, verdict: "unclear", wording: null, fromBullet: null }];
  });
}
