import type { Gap } from "../pipeline/gaps.ts";
import type { Suggestion } from "../pipeline/suggest.ts";
import type { LocationTag, RunSummary, ScoredJob } from "../pipeline/types.ts";
import type { PersistedRun } from "../store/seen.ts";
import type { UsageTotals } from "../usage/meter.ts";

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

function trimTrailingZero(s: string): string {
  return s.replace(/\.0$/, "");
}

/** "142000" -> "142k", "8400" -> "8.4k", "1200000" -> "1.2M". */
function abbreviateTokens(n: number): string {
  if (n >= 1_000_000) {
    const millions = n / 1_000_000;
    return `${trimTrailingZero(millions.toFixed(millions < 10 ? 1 : 0))}M`;
  }
  if (n >= 1_000) {
    const thousands = n / 1000;
    return `${trimTrailingZero(thousands.toFixed(thousands < 10 ? 1 : 0))}k`;
  }
  return String(Math.round(n));
}

function formatTokensAndCost(usage: UsageTotals): string {
  return `${abbreviateTokens(usage.inputTokens)} in / ${abbreviateTokens(usage.outputTokens)} out · ~$${usage.costUsd.toFixed(2)}`;
}

/**
 * Per-posting progress line (spec Task 21). Tokens and running cost only —
 * the call count and "unmeasured" caveat belong to the end-of-run summary,
 * where there is room to spell them out; this one has to stay short enough to
 * fit next to a stage label that is itself changing every posting.
 */
export function formatUsageShort(usage: UsageTotals): string {
  return formatTokensAndCost(usage);
}

/**
 * The cost is an ESTIMATE from a local price table, never a bill — every
 * place this number appears must say so. A call whose usage could not be
 * read is counted in `callsWithoutUsage` and, when non-zero, is surfaced
 * here rather than silently folded into a total that then under-reports.
 */
export function formatUsageLine(usage: UsageTotals): string {
  const note =
    usage.callsWithoutUsage > 0
      ? `(estimate, ${usage.callsWithoutUsage} calls unmeasured)`
      : "(estimate)";
  return `💸 ${usage.calls} model calls · ${formatTokensAndCost(usage)} ${note}`;
}

export function formatSummary(
  summary: RunSummary,
  sentCount: number,
  failedDeliveries = 0,
): string {
  const screenedLine =
    `Screened to ${summary.screened} (${summary.alreadyScored} already scored)` +
    (summary.droppedForBudget > 0
      ? ` (${summary.droppedForBudget} dropped for budget — raise maxJudge to see them)`
      : "") +
    ` · scored ${summary.judged} · below the bar: ${summary.below} · not scored: ${summary.unscored}`;

  const roleDropNote =
    summary.droppedForRole > 0 ? ` (${summary.droppedForRole} wrong profession)` : "";

  const lines = [
    `Fetched ${summary.fetched} · after filters ${summary.filtered}${roleDropNote} · ` +
      `already sent: ${summary.alreadySent}`,
    screenedLine,
    `sent: ${sentCount}`,
  ];
  if (sentCount === 0) lines.push("Nothing cleared the bar this run.");
  if (failedDeliveries > 0) {
    lines.push(
      `Could not deliver ${failedDeliveries} card(s) — not marked as sent, ` +
        `will be offered again next run.`,
    );
  }
  if (summary.sourceErrors.length > 0) {
    lines.push(`Source failures: ${summary.sourceErrors.join("; ")}`);
  }
  if (summary.modelErrors.length > 0) {
    lines.push(`Model failures: ${summary.modelErrors.join("; ")}`);
  }
  lines.push(formatUsageLine(summary.usage));
  return lines.join("\n");
}

/**
 * Spec D-11. This is the owner's to-do list: the keywords postings kept asking
 * for that her resume does not claim. Adding a term here to `keywords.yaml` is
 * only honest if she also adds the experience to her resume — the inventory is a
 * claim about the resume, not a wish list — so the wording says so.
 */
export function formatGaps(gaps: Gap[], limit: number): string {
  if (gaps.length === 0) {
    return "No gaps in the last run — every requirement scored was covered.";
  }

  const shown = gaps.slice(0, limit);
  const lines = [
    "Most-demanded keywords your resume does not claim:",
    "",
    ...shown.map((g) => `${g.postings} postings · ${g.keyword}`),
  ];

  if (gaps.length > shown.length) {
    lines.push("", `…and ${gaps.length - shown.length} more.`);
  }

  lines.push(
    "",
    "Add one to config/keywords.yaml only if it is genuinely in your resume — " +
      "the inventory is a claim about the resume, and an interview will test it.",
  );

  return lines.join("\n");
}

/**
 * Task 23: the most recent run's cost and a best-first line per scored
 * posting. Capped at `limit` (Telegram's 4096-character message limit) —
 * the file named on the last line is the complete record; this message is
 * a pointer to it.
 */
export function formatLastRun(run: PersistedRun, logPath: string, limit: number): string {
  const sorted = [...run.results].sort((a, b) => b.percent - a.percent);
  const shown = sorted.slice(0, limit);

  const lines = [
    `Last run: ${run.startedAt} → ${run.finishedAt}`,
    formatUsageLine(run.usage),
    "",
    ...shown.map((r) => `${r.percent}% · ${r.title} · ${r.company}`),
  ];

  if (sorted.length > shown.length) {
    lines.push(`…and ${sorted.length - shown.length} more.`);
  }

  lines.push("", `Full detail: ${logPath}`);
  return lines.join("\n");
}

/**
 * Spec D-14/D-15. Three verdicts, and "absent" is reported as plainly as the
 * other two — a gap she genuinely does not have tells her something real. The
 * bot proposes; it never edits her resume or her inventory.
 */
export function formatSuggestions(suggestions: Suggestion[]): string {
  if (suggestions.length === 0) {
    return "No suggestions — run /search first, or nothing was missing.";
  }

  const covered = suggestions.filter((s) => s.verdict === "covered");
  const unclear = suggestions.filter((s) => s.verdict === "unclear");
  const absent = suggestions.filter((s) => s.verdict === "absent");

  const lines: string[] = [];

  if (covered.length > 0) {
    lines.push("✍️ You have this — the posting just words it differently:", "");
    for (const s of covered) {
      lines.push(`• ${s.keyword}`);
      lines.push(`  add: ${s.wording}`);
      lines.push(`  from: "${s.fromBullet}"`);
      lines.push("");
    }
  }

  if (unclear.length > 0) {
    lines.push(
      "🤔 Only you know — your experience bullets do not settle these:",
      unclear.map((s) => s.keyword).join(", "),
      "",
    );
  }

  if (absent.length > 0) {
    lines.push(
      "❌ Not in your experience — do not add these:",
      absent.map((s) => s.keyword).join(", "),
      "",
    );
  }

  lines.push(
    "Copy only what you can defend in an interview. Nothing here has been " +
      "written to your resume or to config/keywords.yaml.",
  );

  return lines.join("\n");
}
