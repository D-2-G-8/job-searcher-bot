import type { RawJob } from "../sources/types.ts";
import { classifyLocation } from "./classifyLocation.ts";
import { detectLanguage } from "./detectLanguage.ts";
import type { Job } from "./types.ts";

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&mdash;": "—",
  "&ndash;": "–",
  "&rsquo;": "'",
  "&lsquo;": "'",
  "&hellip;": "…",
};

function decodeEntities(input: string): string {
  return input
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp|mdash|ndash|rsquo|lsquo|hellip);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)));
}

export function htmlToText(html: string, escapeDepth: 1 | 2): string {
  if (escapeDepth !== 1 && escapeDepth !== 2) {
    // A `for (let i = 1; i < escapeDepth; ...)` loop treats `undefined` (and
    // anything else that isn't 1 or 2) as if it were depth 1 — silently
    // returning raw, undecoded markup as posting text instead of failing
    // loudly. Every source must declare its depth explicitly.
    throw new Error(`htmlToText: escapeDepth must be 1 or 2, got ${JSON.stringify(escapeDepth)}`);
  }
  // Peel any escaping ABOVE the markup layer, so tags become tags.
  let working = html;
  for (let i = 1; i < escapeDepth; i += 1) working = decodeEntities(working);

  // Strip the markup while entities that merely LOOK like tags are still
  // encoded — this is what keeps "&lt;int&gt;" out of the tag stripper's reach.
  working = working
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ");

  // Now decode what was always meant to be text.
  return decodeEntities(working).replace(/\s+/g, " ").trim();
}

export function normalize(
  raw: RawJob,
  source: { id: string; company: string; escapeDepth: 1 | 2 },
): Job {
  const text = htmlToText(raw.contentHtml, source.escapeDepth);
  return {
    id: `${source.id}:${raw.id}`,
    sourceId: source.id,
    title: raw.title.trim(),
    company: source.company,
    location: raw.location,
    locationTags: classifyLocation(raw.location),
    url: raw.url,
    text,
    language: detectLanguage(text),
    departments: raw.departments,
    updatedAt: raw.updatedAt,
  };
}
