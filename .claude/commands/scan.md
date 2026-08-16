---
description: Run a job search through Claude Code (subscription tokens) instead of the paid API. Produces the same run log, report and database row /search does.
argument-hint: "[limit]"
---

# /scan — the subscription path

**Cost: subscription tokens (this Claude Code session's plan), $0 of API
spend.** `/search` in Telegram is unchanged and remains the paid path — use
this command when you want a run without touching the API bill. Nothing here
calls the Anthropic API.

This command reproduces exactly what `/search` in Telegram does — fetch,
filter, screen, extract each posting's required keywords, score coverage,
rank, log — except the "extract each posting's required keywords" step runs
as Claude Code subagents (`posting-extractor`) instead of a model call billed
to the owner's Anthropic API key. Every other step calls the identical
`src/` code `/search` calls; see `scripts/candidates.ts` and
`scripts/finish-run.ts` for exactly which functions.

Optional argument: `$ARGUMENTS` — a limit on how many postings to score this
run (overrides `profile.maxJudge`). Leave empty to use the profile's default
cap, same as a plain `/search`.

## Steps

1. **Fetch, filter, screen.** Run:

   ```
   node --experimental-strip-types scripts/candidates.ts
   ```

   If `$ARGUMENTS` is a number, append ` --limit $ARGUMENTS`. If it is the
   word `all`, append ` --limit all` — no cap, every screened posting is
   scored. If it contains `floor N`, append ` --floor N` as well: the floor in
   profile.yaml is tuned for the PAID path's budget, and this path has none,
   so widening it here costs nothing but time.

   If `$ARGUMENTS` is empty, run the command exactly as written above and let
   `profile.maxJudge` apply.

   **On `all`.** It is the honest option but not always the fast one: an
   uncapped run at floor 5 is currently ~640 postings and roughly 1.4M input
   tokens of subagent work. The scored record means a capped run is not a
   lesser run — it is the same sweep, resumed. If the owner wants everything,
   either let `all` run long, or say so and run `/scan 150` a few times; both
   reach the same end and the second gives her results to read in between.

   Do not confuse `--limit all` with `--all`. `--limit all` removes the cap on
   how many postings this run scores. `--all` re-scores postings already
   scored against the current inventory, mirroring `/search all` — add it only
   if she asks for a re-scan in so many words, since it spends work on answers
   already on disk.

   The funnel counts (fetched / kept / screened / droppedForRole /
   alreadyScored / droppedForBudget / final candidate count) are printed to
   stderr — report them to the owner now, before doing anything else, exactly
   as `/search`'s progress messages would.

   stdout is either the candidates JSON itself, or — if it would have
   exceeded 1MB — a single line holding the path to a file holding that JSON
   instead. Check which: if stdout parses as JSON with a top-level
   `candidates` array, use it directly; if stdout is instead a bare
   filesystem path, read that file and parse it as JSON. Keep the parsed
   object in memory (or in a temp file) — you need `startedAt`, `fingerprint`
   and the full `candidates` array again in step 4.

   If `candidates` is empty, stop here and tell the owner there is nothing to
   score — do not run the remaining steps.

2. **Extract, in parallel, in batches of ~5.** Split the `candidates` array
   into groups of about 5 postings each. For each group:
   - Write the group (each entry as `{ jobId, title, text }` — no need to
     carry the other candidate fields into the batch file) to its own temp
     JSON file.
   - Dispatch a `posting-extractor` subagent for that batch, pointing it at
     the batch file. Dispatch every batch's subagent in the same turn so
     they run in parallel, not one after another.
   - Each subagent returns strict JSON: `{ "<jobId>": ["term", ...], ... }`.

   If a subagent's response is not valid JSON, or omits a jobId it was given,
   treat those jobIds as having no extraction — do not invent terms for them
   and do not retry indefinitely. `scripts/finish-run.ts` treats a missing
   jobId as "unscored" (retried on a future run), which is the correct and
   safe fallback — never fabricate an extraction to fill the gap.

3. **Merge.** Combine every batch's JSON object into one map (later batches
   must not overwrite earlier ones — the jobId sets are disjoint by
   construction from step 2). Write:

   ```json
   { "startedAt": "<the candidates file's startedAt, unchanged>", "extractions": { "<jobId>": ["term", ...], ... } }
   ```

   to a temp JSON file.

4. **Finish the run.** Run:

   ```
   node --experimental-strip-types scripts/finish-run.ts <path to the candidates JSON from step 1> <path to the merged extractions JSON from step 3>
   ```

   This applies the D-4a locatability guard to every extraction (dropping
   anything a subagent invented that is not actually in the posting text),
   computes coverage, ranks, aggregates gaps, and writes the run to
   `logs/runs-<date>.jsonl`, `logs/runs-<date>.txt` and the database — marking
   every scored posting so it is not re-scored (and, on `/search`, not
   re-billed) next time. It records `costUsd: 0` and `via: "subscription"` in
   the log entry.

5. **Report back.** Relay `finish-run.ts`'s own printed output: how many
   postings were scored vs. unscored, how many gap keywords were found, the
   top postings by coverage, and the two file paths it wrote
   (`logs/runs-<date>.jsonl` and the matching `.txt` report). Point the owner
   at the `.txt` report for tailoring her resume — same as `/last` in
   Telegram would.

## What this does NOT do

- Does not send anything to Telegram, and does not touch the "already sent"
  history (`markSent`) — this is a report to read, not a delivery. Run
  `/search` separately (paid) if she wants matches pushed to Telegram.
- Does not call the Anthropic API at any point.
- Does not edit `config/keywords.yaml` — gaps are reported, never applied.
