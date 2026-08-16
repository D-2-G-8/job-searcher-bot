/**
 * Terminal progress for a run.
 *
 * An earlier version deduplicated by the line's SHAPE — the label with every
 * number stripped — so that a per-posting update could not print a line per
 * posting. It worked too well: "Scoring postings… 1/30 · 16k in / 3.8k out"
 * and "… 30/30 · 124k in / 65k out" share one shape, so the scoring phase
 * printed a single line and then went silent for its entire duration. That is
 * the longest phase and the only one where watching it move is the point.
 *
 * Deduplicating on the exact line keeps the property that mattered — a label
 * repeated verbatim is not printed twice — while letting every advance of the
 * counter through. At the current per-run budget that is about thirty lines,
 * which is what a terminal is for.
 */
export function createStageLogger(write: (line: string) => void): (label: string) => void {
  let last: string | null = null;
  return (label: string): void => {
    if (label === last) return;
    last = label;
    write(`[search] ${label}`);
  };
}
