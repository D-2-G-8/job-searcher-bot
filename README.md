# Job Searcher Bot

Pulls open positions from configured career sites, measures how much of each
posting's required vocabulary the owner's resume claims, and sends the strongest
matches to Telegram — with the list of keywords that are missing.

The missing list is the point: it is what to add to the resume to clear an ATS
keyword filter.

## Setup

1. `npm install`
2. `cp .env.example .env` and fill in:
   - `TELEGRAM_BOT_TOKEN` — from @BotFather
   - `ANTHROPIC_API_KEY`
   - `TELEGRAM_ALLOWED_CHAT_ID` — message the bot once; it replies with your id
3. Review `config/keywords.yaml`. It is hand-maintained on purpose: it is a claim
   about what the resume says, and nothing writes to it automatically.
4. `npm start`

## Commands

| Command | Behaviour |
|---|---|
| `/search` | Score new postings and send the matches |
| `/search all` | Send the current top matches, ignoring history |
| `/gaps` | Keywords postings demanded that the resume does not claim |
| `/status` | How many postings have been sent so far |
| `/reset` | Clear the history |
| `/help` | Command list |

## How the score works

1. Postings are fetched and filtered by department and stop-word.
2. A deterministic keyword screen drops postings sharing almost no vocabulary
   with the inventory. No model call.
3. For each survivor, a model extracts the posting's required keywords. Any term
   it returns that does not appear verbatim in the posting is discarded.
4. Those requirements are matched against the inventory — exactly first, then a
   single model call adjudicates only the leftovers. Every credit it proposes is
   validated against the inventory before being counted.
5. Coverage is `matched ÷ required`. The bands live in `config/profile.yaml`.

Design and decisions: `docs/specs/2026-08-15-job-searcher-design.md`.
