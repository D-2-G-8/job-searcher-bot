/**
 * Spec D-4a: a requirement the owner is told she is missing must be one the
 * posting actually used. Anything not locatable in the text is dropped.
 *
 * Canonicalising the whole posting into one contiguous string (as
 * `canonical()` does) and testing substring containment has no word
 * boundaries: two adjacent words can spell a keyword the posting never
 * contained (e.g. "strong opinions" contains "Go" as a substring). This
 * matters most for exactly the short, single-word terms a model is most
 * likely to hallucinate. Canonicalise while preserving word boundaries —
 * lowercase, split on non-alphanumerics, rejoin with single spaces, pad
 * with a leading/trailing space — and test containment on that spaced
 * form instead, so a match only counts across whole word boundaries.
 *
 * Task 24: this used to live inline inside `extractRequirements`, which only
 * the API path called. It is exported here so BOTH the API path (via
 * `extractRequirements`) and the subscription path (`scripts/finish-run.ts`,
 * which validates keywords a Claude Code agent extracted) run every keyword
 * through the exact same check before the owner is told she is missing it.
 */
export function filterLocatable(keywords: string[], postingText: string): string[] {
  const spaced = (s: string) =>
    ` ${s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ")} `;

  const haystack = spaced(postingText);
  return keywords.filter((k) => {
    const key = spaced(k);
    return key.trim() !== "" && haystack.includes(key);
  });
}
