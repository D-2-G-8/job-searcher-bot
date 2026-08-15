import type { Lang } from "../profile/types.ts";

const CYRILLIC = /[Ѐ-ӿ]/g;
const LETTER = /\p{L}/gu;
const RUSSIAN_SHARE_THRESHOLD = 0.2;

/**
 * Implements spec D-5 (resume column selection by posting language). No
 * consumer exists yet — the only configured source is English-only and the
 * keyword inventory (`config/keywords.yaml`) has no Russian column, so the
 * result is computed and stored on `Job.language` but nothing branches on it.
 * Kept live because the next source may be Russian-language.
 */
export function detectLanguage(text: string): Lang {
  const letters = text.match(LETTER)?.length ?? 0;
  if (letters === 0) return "en";
  const cyrillic = text.match(CYRILLIC)?.length ?? 0;
  return cyrillic / letters > RUSSIAN_SHARE_THRESHOLD ? "ru" : "en";
}
