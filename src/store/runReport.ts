import type { RunLogEntry } from "../pipeline/types.ts";

/**
 * The human-readable half of a run's record.
 *
 * The JSONL log is the machine copy: complete, but nested and awkward to read.
 * The owner's actual workflow is to pick one posting, check her experience
 * against its requirements, and rewrite her resume around that posting's
 * vocabulary before applying. For that she needs three things per posting —
 * the link, the role, and the posting's keyword list — flat enough to work
 * from in an editor.
 *
 * The matched/missing split follows because it is the tailoring checklist:
 * "missing" is literally what to add before sending the resume. The coverage
 * percentage leads each block only as a sort key, not as a verdict.
 */
export function formatRunReport(entry: RunLogEntry): string {
  const when = entry.startedAt.replace("T", " ").slice(0, 16);
  const cost = entry.usage?.costUsd ?? 0;

  // Which path produced this run is load-bearing, not trivia: the subscription
  // path does not run the adjudication step, so its percentages are literal
  // matches only and come out LOWER than an API run over the same postings.
  // Two reports side by side would otherwise look like the tool contradicting
  // itself. Closer to what a real ATS does, but not comparable — say so here.
  const provenance =
    entry.via === "subscription"
      ? "via Claude Code subscription · no API spend · literal matches only, " +
        "no model-credited equivalents — percentages here are lower than an API " +
        "run over the same postings, and closer to what an ATS actually sees"
      : `via the Anthropic API · ~$${cost.toFixed(2)} · includes model-credited ` +
        "equivalents, starred below";

  const out: string[] = [
    `# Run ${when} UTC`,
    "",
    `${entry.results.length} postings scored`,
    provenance,
    "",
    "Each block: the link, the role, and every keyword the posting requires.",
    "ADD is your tailoring checklist — the terms to work into your resume",
    "before applying to that posting.",
    "",
  ];

  // Best first: the posting closest to a match is the one worth tailoring for.
  const sorted = [...entry.results].sort((a, b) => b.coverage.percent - a.coverage.percent);

  for (const r of sorted) {
    const c = r.coverage;
    out.push(
      "",
      "=".repeat(78),
      `${c.percent}%  ${r.title}`,
      `${r.company}${r.location ? ` · ${r.location}` : ""}`,
      r.url,
      "",
      `KEYWORDS IN THIS POSTING (${c.required.length}):`,
      c.required.join(", "),
      "",
      `YOU ALREADY HAVE (${c.matched.length}):`,
      c.matched.length === 0
        ? "  —"
        : c.matched.map((m) => (m.via === "model" ? `${m.required}*` : m.required)).join(", "),
      "",
      `ADD TO YOUR RESUME (${c.missing.length}):`,
      c.missing.length === 0 ? "  —" : c.missing.join(", "),
    );
  }

  out.push(
    "",
    "",
    "* credited by the model as an equivalent wording, not a literal match.",
    "  A real ATS matches strings, so treat starred terms as NOT yet covered",
    "  and write the posting's exact wording into your resume.",
  );

  return out.join("\n");
}
