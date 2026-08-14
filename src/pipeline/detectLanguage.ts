import type { Lang } from "../profile/types.ts";

const CYRILLIC = /[Ѐ-ӿ]/g;
const LETTER = /\p{L}/gu;
const RUSSIAN_SHARE_THRESHOLD = 0.2;

export function detectLanguage(text: string): Lang {
  const letters = text.match(LETTER)?.length ?? 0;
  if (letters === 0) return "en";
  const cyrillic = text.match(CYRILLIC)?.length ?? 0;
  return cyrillic / letters > RUSSIAN_SHARE_THRESHOLD ? "ru" : "en";
}
