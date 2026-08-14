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

export function htmlToText(html: string): string {
  // Two decode passes: Greenhouse double-escapes, so "&lt;p&gt;" must first
  // become "<p>" before tag-stripping can see it as a tag.
  const once = decodeEntities(html);
  const twice = decodeEntities(once);
  return twice
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalize(raw: RawJob, source: { id: string; company: string }): Job {
  const text = htmlToText(raw.contentHtml);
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
