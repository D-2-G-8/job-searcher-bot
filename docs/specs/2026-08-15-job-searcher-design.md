# Job Searcher Bot — Design

Date: 2026-08-15
Status: approved for MVP implementation

## Problem

Manually checking company career pages for roles that fit a specific resume is
slow and easy to abandon. The bot pulls open positions from a configured list of
career sites, scores each one against the owner's actual experience, and pushes
the strongest matches to Telegram on demand.

Trigger: the `/search` command in a Telegram bot.

## Scope

**MVP (this document).**

- One source: Anthropic's job board.
- Resume read from `about-me.md` in the repository.
- Target roles, stop-words, locations and thresholds configured in
  `config/profile.yaml`, edited by hand.
- Runs as a single local Node process. Secrets in `.env`.

**v1 (explicitly out of scope here).**

- Web UI where a user enters their own Telegram bot token and Anthropic API key,
  so the deployment can be shared without exposing the owner's credentials.
- Deployment to Vercel. This forces webhooks instead of long polling, because
  serverless has no long-running process.
- Customisation of source links, locations and resume through that UI.

The v1 constraints are recorded in "Deferred to v1" below, because they change
the architecture rather than extend it.

## Calibration findings

These numbers come from a throwaway probe against the live board on 2026-08-15
and are the reason several decisions below look the way they do. They are a
snapshot; re-run the probe before treating them as current.

- The board returns 427 jobs in a single request, with full description text.
- The highest score any Anthropic role reached against this resume was **82**.
  A 95% threshold — the original requirement — returns nothing, on every run.
- Location breakdown: 309 USA onsite, 45 remote (US-anchored), 41 Europe onsite,
  32 APAC/Canada, **0 Portugal**.
- Every posting is in English, so the Russian resume column is unused today. The
  language rule is still built, because it is why the resume has two columns and
  because the next source may be Russian-language.

## Decisions

**D-1. Score is a rubric total, not a similarity number.**
A judge model returns a 0-100 score broken down across five weighted criteria,
with quotes. A cosine similarity would be cheaper but could not explain itself,
and an unexplained number is not actionable when deciding whether to apply.

**D-2. Tiers and a top-N, not a single hard threshold.**
`>=75` is "strong", `65-74` is "worth a look", below that is counted but not
sent. The bot always reports what it saw, so silence is never ambiguous.
Thresholds and N live in `config/profile.yaml`. Rationale: see calibration —
a fixed high threshold produces an empty result set indefinitely.

**D-3. Location is a tag and a score component, not a hard filter.**
At Anthropic a `remote / usa / portugal / remote europe` filter drops only 73 of
427 postings, because "usa" admits 72% of the board. Hard-filtering on it would
imply precision it does not have. Remote postings get a scoring bonus; onsite
postings are labelled (`remote`, `US relocation`, `Europe onsite`) and kept.

**D-4. The judge must cite, or its answer is rejected.**
Every verdict carries 2-3 quotes from the posting and 2-3 matched experience
bullets. A response without them is re-requested, then dropped. Without this the
score is a number the model invented and nothing detects that.

**D-5. Resume column is selected by the posting's language.**
A Russian-language posting is judged against the Russian experience column, an
English one against the English column. The columns are deliberate rewrites of
the same facts, not translations, so mixing them degrades the match.

**D-6. Deduplication keyed on job id plus `updatedAt`.**
`/search` sends only what has not been sent before; a re-posted or edited role
returns. `/search all` ignores history and returns the full current top-N.

**D-7. A missing skill lowers the score; it does not exclude the posting.**
A language or tool the owner knows less well is a gap in degree, and the rubric
already measures degree. Concretely: a posting demanding strong Python is not
filtered out — it loses stack points proportional to the distance between what it
asks and the proficiency declared in `config/profile.yaml`. Filtering on it would
hide roles that are a strong domain match with one soft requirement, which is
exactly the set worth seeing. The same reasoning as D-3.

**D-8. Unwanted kinds of work are penalised by the rubric, not stop-worded.**
People management, SRE and travel-heavy customer-facing roles are scored down by
the "Role type" criterion rather than excluded by `hardFilter`. Recording them in
both places, as an earlier draft of this document did, is two mechanisms for one
rule that will disagree the first time either is edited. The rubric is the one
that survives, because a penalised posting stays visible with its reason attached
and shows up in `/status` counts, whereas a filtered one disappears silently.
Measured effect: the penalty alone already keeps them out of both tiers —
Tech Lead Manager scored 60 and engineering-manager roles landed nearby, against
a 65 floor for the yellow tier.

Consequence: `config/profile.yaml` ships with an **empty** stop-word list. Its
purpose is to record what the owner has seen and does not want again. Seeding it
with guesses would hide postings on grounds nobody chose, which is the failure
D-3 and D-7 both exist to prevent. `hardFilter` remains in the pipeline because
the list is expected to grow.

## Architecture

```
src/
  index.ts                  entry point, starts the bot
  profile/
    parseAboutMe.ts         markdown table -> ExperienceBullet[] {company, ru, en}
    loadProfile.ts          about-me.md + profile.yaml -> Profile
  sources/
    types.ts                interface JobSource { id; fetch(): Promise<RawJob[]> }
    greenhouse.ts           board slug -> postings
    registry.ts             sources.yaml -> JobSource[]
  pipeline/
    normalize.ts            RawJob -> Job {id,title,company,location,url,text,updatedAt}
    detectLanguage.ts       posting text -> 'ru' | 'en'
    classifyLocation.ts     location string -> LocationTag[]
    hardFilter.ts           stop-words, departments, explicit exclusions
    screen.ts               cheap model, coarse score, cuts the long tail
    judge.ts                strong model, rubric -> score + reasoning + citations
    rank.ts                 sort, tier, take top-N
  store/
    seen.ts                 SQLite: what has already been sent
  telegram/
    bot.ts                  grammY, commands
    progress.ts             edits a single status message in place
    format.ts               job card rendering
config/
  profile.yaml              targets, stop-words, locations, thresholds, top-N
  sources.yaml              source list
```

Boundaries: `sources/` knows nothing about matching, `pipeline/` knows nothing
about Telegram, `telegram/` knows nothing about any specific job board. Adding a
site is a new file under `sources/` plus a line in `sources.yaml`; nothing else
is touched.

### Flow of `/search`

1. Reject any chat outside the allowlist.
2. Reply `Searching...`; this one message is edited as progress advances.
3. Fetch each configured source, normalise, detect language, classify location.
4. `hardFilter` — stop-words, excluded departments.
5. `seen.filterNew` — drop what was already sent (skipped for `/search all`).
6. `screen` — cheap model in batches, cut to the plausible set.
7. `judge` — strong model, bounded concurrency, rubric scoring.
8. `rank` — sort, assign tiers, take top-N.
9. Send cards, record them as seen, post a summary line.

### Rubric

| Criterion | Weight | What it measures |
|---|---|---|
| Stack | 30 | Overlap with the proficiency map in `profile.yaml`, weighted by how far each demanded skill sits from the declared level (see D-7) |
| Domain | 25 | AI tooling, agents, evals, RAG, developer tools, reliability |
| Seniority | 20 | Senior/Staff against the years and level demanded |
| Role type | 15 | IC full-stack rewarded; people management, SRE and travel-heavy customer-facing penalised (see D-8) |
| Location | 10 | remote > US relocation > Europe onsite |

The judge returns JSON: `score`, per-criterion breakdown, quotes from the
posting, matched experience bullets, and what is missing.

### Job card

```
[tier] 82 - Staff Software Engineer, People Products
Anthropic - remote: Remote-Friendly (Travel Required) | SF

Stack 26/30 - Domain 22/25 - Seniority 17/20 - Role 12/15 - Location 5/10

Matched:
- "8+ years as a Fullstack or product engineer, tech lead"
  <-> Senior Fullstack + tech lead on a 0-to-1 product
- "shipped LLM-native features or applications"
  <-> AI-powered code review tool on the Claude API

Missing: no HR/people-domain experience

<url>
```

Tier markers: green `>=75`, yellow `65-74`. Location markers: `remote`,
`US relocation`, `Europe onsite`.

### Commands

| Command | Behaviour |
|---|---|
| `/search` | New matches only |
| `/search all` | Full current top-N, ignoring history |
| `/status` | Last run: counts per stage, how many were sent |
| `/reset` | Clear the seen history |
| `/help` | Command list |

## Error handling

- A source that fails is named in the summary; remaining sources still run.
- Model errors and rate limits are retried with backoff. If they persist, the
  cards already produced are sent and the summary states how many postings went
  unscored.
- A per-run budget cap in config bounds judge calls. Anything beyond it is
  reported as unscored rather than silently dropped.
- Missing `TELEGRAM_BOT_TOKEN` or `ANTHROPIC_API_KEY` fails at startup with a
  message naming the variable.

## Testing

At least one happy path and one failure path per unit, written with the code.

- `parseAboutMe` — a fixed table, and a malformed table.
- `classifyLocation` — table-driven over real board strings, including
  `Remote-Friendly, United States; San Francisco, CA | New York City, NY`.
- `detectLanguage` — Russian and English samples, and a mixed-language posting.
- `hardFilter`, `rank` and tiering — pure functions, table-driven.
- `greenhouse` — a trimmed JSON fixture of the real payload.
- `screen` / `judge` — mocked client. Asserts that the correct language column
  reaches the prompt, that the proficiency map reaches it too, and that a
  citation-less response is rejected.
- Stack scoring under D-7 — a posting demanding a skill declared `basic` scores
  lower than the same posting demanding one declared `expert`, and neither is
  excluded. This is the regression test for the rule; without it the next edit to
  `hardFilter` can quietly reintroduce skill-based exclusion.
- End-to-end — board fixture plus mocked model and Telegram: cards are sent and
  `seen` is written.

Assertions pin expected values literally. A test that derives its expectation
from the code under test asserts nothing.

## Deferred to v1

- **Per-user credentials.** Requires a UI and a way to reach a user's key from an
  asynchronous Telegram webhook. Storing them server-side means holding other
  people's secrets; the alternative is encrypting them into the webhook URL so
  nothing is stored. Both were reviewed; the choice is deferred with the feature.
- **Vercel deployment.** Serverless forbids long polling, so the bot moves to
  webhooks, and the function time limit forces streaming cards as they are
  judged instead of sending them in one batch at the end.
- **Deduplication under zero storage.** `seen` needs a store. A zero-storage
  deployment loses `/search` vs `/search all` and always returns the current
  top-N.
- **Resume customisation.** `about-me.md` is ~19 KB and does not fit in a URL
  (~2 KB practical limit), so a shared deployment needs a store for it. Source
  links and locations are a few hundred bytes and do fit.
- **More sources.** The `JobSource` interface exists from day one; only the
  Anthropic adapter is implemented.

## Open items

- `config/profile.yaml` is seeded from the calibration run and must be reviewed by
  the owner before the first real run. Two parts:
  - Target: Senior/Staff full-stack with an AI component. The stop-word list
    starts empty and is filled by the owner from what the bot actually sends —
    see D-8. Languages and tools never belong in it — see D-7.
  - A proficiency map. This does not exist in `about-me.md`, which records what
    was done rather than how well each tool is known, so without the map the
    judge infers proficiency from context. The map replaces that inference and
    drives the stack score. Confirmed by the owner on 2026-08-15:

    | Skill | Level |
    |---|---|
    | TypeScript / JavaScript | expert |
    | Node.js | expert |
    | React | strong |
    | PostgreSQL / SQL | strong |
    | Kafka / event-driven | strong |
    | LLM / prompt engineering / evals | strong |
    | Data pipelines / ETL | strong |
    | RAG / vector databases | working |
    | AWS / S3 | working |
    | Python | basic |
    | Kubernetes / containers | basic |
    | Rust / Go | none |

    Scale: `expert` > `strong` > `working` > `basic` > `none`. Every entry except
    the last three is inferred from `about-me.md`; the last three were stated
    directly and are not derivable from it.


---

# AMENDMENT — keyword coverage replaces rubric scoring

Date: 2026-08-15, mid-implementation (Tasks 1-7 complete or in flight)
Amends: `docs/specs/2026-08-15-job-searcher-design.md`

## Why this amendment exists

The original spec measured **semantic fit**: how well a posting suits the owner,
scored 0-100 across five weighted criteria. The owner has since stated what the
95% in the original request meant, and it is a different quantity: her HR filters
are ATS keyword matchers, and she needs her **resume to contain >95% of a
posting's keywords** to reach their top-5 and be called.

Those are not the same measurement, and the original analysis that concluded
"95 is unreachable, the ceiling is 82" was correct about semantic fit and
irrelevant to what she asked for. D-1 and D-2 argue from that analysis and are
superseded below.

## The measurement, stated precisely

Coverage is directional and its denominator decides everything.

- **Direction:** posting → resume. What fraction of the *posting's* keywords does
  the *resume* contain. Not the reverse.
- **Denominator:** the posting's **required skills**, not every term in its text.

Measured on the live Anthropic board before deciding:

| Denominator | Coverage of the owner's 68 keywords |
|---|---|
| The full posting text | 4-25% |
| The requirements section only | high — the top posting demands Fullstack, tech lead, LLM-native, end-to-end, architecture, production, and her list carries all six |

An ATS matches required skills against a résumé, not prose against prose. In that
denominator 95% is both achievable and meaningful; against the full text it is
neither. Choosing the wrong denominator would have produced a bot that reports
9% for a posting she is an excellent ATS match for.

## Decisions

**D-1 (superseded). Score is a rubric total, not a similarity number.**
Retired. The five-criterion rubric measured semantic fit, which is not what the
owner's filter measures. Retained in history because D-4's citation requirement
was built on it and survives in amended form as D-4a.

**D-2 (superseded). Tiers and a top-N, not a single hard threshold.**
Retired in its reasoning — the reasoning was that 95 is unreachable, which is
false for coverage. Tiers survive for a different reason, restated as D-2a.

**D-1a. The score is keyword coverage: matched required keywords ÷ required
keywords, as a percentage.**
One number, defined by counting, not by a model's judgement of fit. A model is
still used to *extract* the posting's required keywords and to *resolve synonyms*,
but the arithmetic is arithmetic. This is what makes 95% a meaningful gate rather
than a number a model invented.

**D-2a. Two bands, and the lower one is the actionable one.**
`>= 95%` is "apply — you clear the ATS". `>= 80%` is "close — worth editing the
resume for". Below 80% is counted and not sent. The lower band exists because a
posting at 88% with four missing keywords she has actually done but worded
differently is the highest-value item the bot can surface: a resume edit converts
it into a top-5 placement. Both thresholds live in config.

**D-3 (unchanged). Location is a tag and a scoring input, never a hard filter.**
Still holds. Location no longer contributes points — there are no points — so it
is now purely a label on the card.

**D-4a. Every reported keyword must be traceable to the posting's text.**
The citation requirement from D-4 survives the metric change and matters more,
not less: a "missing keyword" the owner then writes into her resume must be a
keyword the posting actually used. The extraction step returns each keyword as
the posting phrased it, and a keyword that cannot be located in the posting text
is dropped. Without this the bot invents resume advice.

**D-5 (unchanged). Resume column is selected by the posting's language.**
Still holds, and now also governs which language the keyword list is matched in.

**D-6 (unchanged). Deduplication keyed on job id plus `updatedAt`.**

**D-7 (amended). A missing skill lowers coverage; it does not exclude the
posting.** The principle survives intact — the mechanism changes. There is no
proficiency-weighted stack score any more; a skill the owner lacks is simply a
keyword she does not cover, which lowers the percentage and appears in the
missing list. `hardFilter` still must never consult skills. The regression test
written for Task 6 stands unchanged and still guards the rule.

**D-8 (unchanged). Unwanted kinds of work are penalised, not stop-worded.**
`stopWords` still ships empty and still records only what the owner has seen and
rejected. Note the mechanism weakened: with the rubric gone there is no "role
type" criterion to penalise a management posting, so an unwanted *kind of work*
with high keyword overlap will now score high. This is a real consequence of the
change and the owner accepts it — the missing-keyword report is the product, and
she can read the title.

**D-9 (new). The owner's keyword list is hand-maintained configuration, not
model-extracted from the resume.**
It lives in `config/keywords.yaml`, seeded from the list she supplied, grouped as
she grouped it. Deriving it from `about-me.md` with a model would put a model's
opinion of her skills between her and her own filter results, and she could not
see or correct it. Grouping is preserved because it lets a report say "the whole
reliability cluster is missing" instead of listing eight keywords.

**D-10 (new). The cheap screen is deterministic string matching, not a model.**
A posting the owner covers at 95% necessarily shares most of its required
vocabulary with her keyword list, so a posting containing almost none of her
keywords cannot reach the threshold. The screen counts her keywords present in
the posting text and drops those below a floor. Measured to calibrate the floor:
the strongest postings carried 7-17 of her keywords, so a floor of 3 keeps them
with wide margin. This removes a model call from the hot path entirely — the
previous design spent one on 250 postings per run.

## What this changes in the build

Unaffected, already built: Tasks 1-7 — scaffold, resume parser, profile config,
language and location classification, source adapter, normalisation and hard
filtering, seen store. Every one sits below the scoring layer.

Rewritten: Tasks 8-12. `Verdict` and `Breakdown` in the committed
`src/pipeline/types.ts` encode the five rubric criteria and are replaced by
`Coverage`. `config/profile.yaml`'s `proficiency` map and `thresholds` lose their
meaning and are replaced.

Cost consequence: the run gets cheaper, not dearer. The old design made one
cheap-model call per 25 postings plus one strong-model call per finalist. The new
one makes no model call in the screen and one per finalist.


---

# AMENDMENT 2 — matching accuracy and inventory growth

Date: 2026-08-15, after Tasks 1-12
Amends: the coverage design established in Amendment 1

## Why this amendment exists

Amendment 1 set the metric. Running it against real data showed the metric works
and the *inputs* do not reach the owner's target. Measured on requirement
phrasings lifted verbatim from four live Anthropic postings, using the shipped
`loadKeywords` → `computeCoverage` → `rank` → `formatCard` chain:

| Posting | Exact matching | With naive containment |
|---|---|---|
| People Products | 38% | 50% |
| Backend | 29% | 29% |
| Claude Code | 14% | 43% |
| Full-stack | 29% | 43% |
| **average** | **28%** | **41%** |

Target is 95%. Two distinct causes, only the first of which is a defect.

**Cause 1 — exact matching under-counts.** `LLM-native` does not match the
inventory's `LLM`; `end-to-end` does not match `end-to-end ownership`;
`architectural decisions` does not match `architecture`. D-1a already said a
model resolves synonyms; Task 10 shipped exact matching only. That was a gap
between the decision and the task text, not a decision.

**Cause 2 — the inventory is smaller than the vocabulary postings use.** Real
requirements ask for `backend engineer`, `API design`, `cloud infrastructure`,
`mentorship`, `observability`, `developer experience`, `SDKs`,
`prompt engineering`. The owner plausibly has most of that experience; her
68-keyword list distils her *achievements*, not her *vocabulary surface*. And the
arithmetic is unforgiving: 95% means missing at most one term in twenty, which no
68-term list reaches against free-form requirement prose.

Naive containment was measured and rejected as the fix. It recovered
`React development → React` correctly and `API → Claude API` incorrectly: the
posting asked for APIs generally, the inventory holds Claude's API specifically.
Fuzzy matching buys recall and sells precision, and precision is what makes the
missing list worth acting on.

## Decisions

**D-1b. Matching is exact first, model-adjudicated for the remainder.**
Every requirement is looked up in `canonicalIndex` — free, deterministic, and
certain. Only the terms that fail that lookup are sent to the model, in one
batched question per posting: for each, which inventory keyword genuinely denotes
the same skill, or none. The model's answer is validated against the inventory
before it is credited: a keyword it names that does not exist is discarded, not
trusted. This is what D-1a meant by "a model resolves synonyms, but the
arithmetic is arithmetic" — the model decides *whether* two terms denote the same
thing; it never decides the score.

**D-1c. A card distinguishes exact credit from inferred credit.**
Each match records whether it came from the index or from the model. The owner is
being told what her resume covers; a credit the model inferred is a weaker claim
than a literal match, and hiding the difference would make the number less
trustworthy than it looks. The card shows inferred matches marked.

**D-11. The inventory is expected to grow, and the bot supplies the evidence.**
The owner keeps the inventory by hand (D-9), so the bot's job is not to edit it
but to tell her what to add. Across a run it aggregates every missing keyword,
counts how many postings demanded each, and reports the most frequent. That list
is simultaneously the answer to "what do I add to `keywords.yaml`" and "what do I
add to my resume" — which is the same question, because the inventory is a claim
about the resume.

This is the mechanism by which coverage rises toward the threshold. The threshold
stays at 95 (D-2a unchanged): it is a target the owner grows into, not a
description of today. Reporting 28% against a 95% bar is the correct behaviour of
a working system, not a failure of one.

**D-12. Nothing may add a keyword to the inventory automatically.**
Not the gap report, not the adjudicator, not a future convenience. D-9's reason
holds: a keyword the owner did not put there is a claim about her experience that
she never made, and coverage built on it would be a number she cannot defend in
an interview. The gap report ends at "here is what postings ask for that you do
not list" — the decision is hers, and so is the edit.


---

# AMENDMENT 3 — `/gaps` proposes resume wording, grounded in real experience

Date: 2026-08-15, after the final whole-branch review
Amends: D-11's gap report

## Why this amendment exists

D-11 gave the owner a list of keywords postings demanded that her resume does not
claim. She asked for the next step: say what to write.

That step is where this tool could do real harm. A gap report that produces
wording for every missing keyword is a machine for putting claims she cannot
defend into a document she sends to employers. The interview finds out, not the
bot.

It also resolves a defect the final review found: `about-me.md`, the bilingual
experience table, and `Profile.bullets` are parsed, validated, and read by
nothing — dead weight the review flagged as misleading, since `config/profile.yaml`
still told the owner her `target` field "reaches the judge prompt". Her experience
bullets are exactly the evidence base a grounded suggestion needs, so this
amendment puts them back to work rather than annotating them as vestigial.

## Decisions

**D-13. A suggestion must be grounded in a specific experience bullet, and the
bullet is cited.**
For each gap, the model is given the owner's actual experience bullets and asked
whether any of them is evidence she has done this thing. A suggestion must name
the bullet it draws on. A suggestion with no cited bullet is discarded before the
report is rendered, and the cited bullet must be one that exists — validated the
same way the adjudicator's credits are validated against the inventory.

This is the same rule as D-4a and D-1b, applied one layer out: a model's output
is checked against its source before the owner sees it. There the risk was an
inflated percentage; here it is text she pastes into a resume, so the check
matters more, not less.

**D-14. The report distinguishes three verdicts, and "you do not have this" is
one of them.**

| Verdict | What the report says |
|---|---|
| `covered` | Her experience shows it; here is wording, and here is the bullet it comes from |
| `unclear` | The bullets do not settle it; the bot says so and asks her |
| `absent` | Nothing in her experience supports it; **no wording is offered** |

The `absent` verdict is the point of the feature, not its failure mode. A gap the
owner genuinely does not have is a real answer — it tells her this posting is not
for her, or that this is the skill to go acquire. Suppressing it, or letting the
model reach for a form of words anyway, converts the tool from an assistant into
a liability.

The model is told explicitly that `absent` is a correct and expected answer, in
the same terms the adjudicator is told that omitting a credit is correct.

**D-15. Suggestions are proposed, never written.**
The bot prints wording. It does not edit `about-me.md`, does not edit
`config/keywords.yaml` (D-12 already forbids that), and does not track what she
accepted. She copies what she agrees with. The asymmetry is deliberate: a wrong
keyword in the inventory inflates a number she can re-measure, whereas a wrong
sentence in her resume is something she has to defend in a room.

**D-16. Suggestions are generated on demand, at `/gaps`, not during `/search`.**
`/search` may run many times between resume edits, and suggestion is a separate
question from scoring. Putting it behind its own command keeps the cost where the
owner triggers it and keeps `/search`'s cost proportional to postings rather than
to gaps.

**D-5 becomes live here.** The suggestion is written in the language of the
posting vocabulary she is targeting, using the matching column of her experience
table — Russian bullets for a Russian-language resume, English for English. Until
now D-5 was implemented and consumed by nothing; this is its first real consumer.

---

# AMENDMENT 4 — twenty sources across two adapters

Date: 2026-08-16
Amends: Scope (line 19: "One source: Anthropic's job board") and the deferred
item "More sources" (line 251: "only the Anthropic adapter is implemented")

## Why this amendment exists

The MVP shipped with a single Greenhouse source. The owner supplied a list of
twenty-two target companies' career pages. Probing them live found that they
are storefronts over two ATS platforms, not twenty-two bespoke sites: three
(Anthropic, Scale AI, Feedzai) are Greenhouse, and seventeen (OpenAI, Harvey,
ElevenLabs, Mistral AI, Decagon, Perplexity, Cognition, Mercor, Synthesia,
DualEntry, Reedsy, Maze, Starbridge, Paires, Euphoric, Mechanize, Idler) are
Ashby. `config/sources.yaml` now configures all twenty; `src/sources/ashby.ts`
is the new adapter.

Two of the owner's twenty-two requested pages do not resolve to either
platform and are **deferred by the owner's explicit choice**, not by default:
Personio (interactiveai's board — 5 jobs) and Sword Health (a JS-rendered
career page whose underlying API platform could not be determined from the
page alone). Both stay out of scope until the owner asks for them by name.

## Decisions

**D-6 is satisfied differently on Ashby than on Greenhouse.** Ashby's job
object carries no `updatedAt`-shaped field, only `publishedAt`, which does not
move when an already-posted role is edited. Handing D-6's dedup key a
timestamp that never changes on edit would silently break the "a re-posted or
edited role returns" guarantee across seventeen of the twenty sources. The
Ashby adapter instead derives `updatedAt` as a short hash of the posting's
title, location, and description HTML: it changes exactly when the posting's
content changes, which is what D-6's dedup key actually needs — a value that
moves on edit, not a timestamp specifically. An Ashby posting therefore
resurfaces in `/search` when its content changes, not when a clock moves;
Greenhouse postings continue to resurface on `updated_at` as before.

---

# AMENDMENT 5 — a role filter, because D-8's chosen mechanism no longer exists

Date: 2026-08-16
Amends: D-8 (both the original and the "unchanged" note in Amendment 1)

## Why this amendment exists

D-8 decided that unwanted *kinds of work* are penalised rather than filtered,
and gave a reason that was right at the time: a penalised posting stays visible
with its reason attached, whereas a filtered one disappears silently.

Amendment 1 deleted the mechanism that decision rested on. With the rubric
replaced by arithmetic keyword coverage there is no "role type" criterion left
to penalise anything, and Amendment 1 said so explicitly. What it could not
foresee was the scale: at one board the leftover was noise, but across twenty
boards **600 of the 1,435 postings that reach scoring are other professions** —
sales, recruiting, marketing, legal, design, clinical roles. They are not
penalised, because nothing penalises any more. They simply queue for a
per-run budget of thirty and cost roughly $60 of a $141 full sweep to be told
what their titles already say.

So D-8's intent survives and its mechanism does not. This amendment restores
the intent with the only mechanism still standing.

## Decisions

**D-17. A posting whose title names a different profession is filtered, and the
filter reads the title only.**
Not the body: a backend posting that mentions "partner with our sales team" is a
backend posting. Reading the body would recreate the stop-word failure D-8 was
written to prevent, where a word appearing anywhere silently removes a match.

**D-18. The role filter never reads skills, seniority, or location.**
- *Skills* remain governed by D-7: a tool the owner does not know lowers her
  coverage and appears in the missing list. It never excludes.
- *Seniority* is deliberately excluded from this filter. Measured: 574 of 846
  engineering titles carry no seniority word at all, and the single most common
  is a bare "Software Engineer" (126 postings) — which at Anthropic and OpenAI
  is the owner's target level. A title-based seniority filter would discard
  precisely the postings this tool exists to find. Narrowing beyond profession
  is done by raising the keyword-coverage floor, which is the owner's own
  metric and does not depend on how a company names its grades.
- *Location* remains a label under D-3, re-measured at twenty sources: a hard
  location filter would remove 119 of 1,435, or 8%.

**D-19. Compensation is not a filter, because the data does not exist.**
Measured across 1,770 postings on eight large Ashby boards: **zero** publish
compensation. The API field is present and empty. Any salary filter would
therefore be a filter on whether a company chose to disclose, not on pay.

**D-20. What the filter drops is reported, never silent.**
This is the half of D-8's reasoning that still holds. The run reports how many
postings the role filter removed, and `/status` can list the titles it dropped
most recently, so a filter that is too aggressive is visible to the owner rather
than discovered by absence. A rule that removes work must be auditable by the
person whose work it removes.
