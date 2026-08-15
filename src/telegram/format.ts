import type { LocationTag, RunSummary, ScoredJob } from "../pipeline/types.ts";

export function formatLocationTags(tags: LocationTag[]): string {
  if (tags.includes("remote")) return "🏠 remote";
  if (tags.includes("portugal")) return "🇵🇹 Portugal";
  if (tags.includes("usa")) return "✈️ US relocation";
  if (tags.includes("europe-onsite")) return "🇪🇺 Europe onsite";
  return "🌍 other";
}

export function formatCard(scored: ScoredJob): string {
  const { job, coverage, band } = scored;
  const marker = band === "apply" ? "🟢" : "🟡";

  const inferred = coverage.matched.filter((m) => m.via === "model").length;
  const coveredLine =
    inferred === 0
      ? `Covered ${coverage.matched.length} of ${coverage.required.length} required keywords.`
      : `Covered ${coverage.matched.length} of ${coverage.required.length} required keywords ` +
        `(${inferred} inferred — worded differently in your resume).`;

  const lines = [
    `${marker} ${coverage.percent}% · ${job.title}`,
    `${job.company} · ${formatLocationTags(job.locationTags)}: ${job.location}`,
    "",
    coveredLine,
    "",
  ];

  // The missing list is the product: it is what she adds to her resume to
  // clear the filter. Never abbreviate it.
  if (coverage.missing.length === 0) {
    lines.push("Nothing missing — your resume covers every requirement.");
  } else {
    lines.push(`Missing: ${coverage.missing.join(", ")}`);
  }

  lines.push("", job.url);
  return lines.join("\n");
}

export function formatSummary(summary: RunSummary, sentCount: number): string {
  const lines = [
    `Fetched ${summary.fetched} · after filters ${summary.filtered} · ` +
      `already sent: ${summary.alreadySent}`,
    `Screened to ${summary.screened} · scored ${summary.judged} · ` +
      `below the bar: ${summary.below} · not scored: ${summary.unscored}`,
    `sent: ${sentCount}`,
  ];
  if (sentCount === 0) lines.push("Nothing cleared the bar this run.");
  if (summary.sourceErrors.length > 0) {
    lines.push(`Source failures: ${summary.sourceErrors.join("; ")}`);
  }
  return lines.join("\n");
}
