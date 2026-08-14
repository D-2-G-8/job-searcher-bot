/**
 * Reduces a term to the key used for matching. Two spellings of the same
 * concept must reduce to the same key; two different concepts must not.
 *
 * Strips only what varies between spellings — case, surrounding space, and the
 * punctuation people put inside technology names (`Node.js` / `node js`,
 * `event-driven` / `event driven`). Digits are kept, because `0-to-1` and
 * `React 18` mean something.
 */
export function canonical(term: string): string {
  return term
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "");
}
