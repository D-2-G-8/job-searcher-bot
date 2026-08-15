# Job Searcher Bot — MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Telegram bot whose `/search` command pulls open positions from configured career sites, scores each against the owner's resume with a rubric, and sends the strongest matches back as cards.

**Architecture:** One long-polling Node process. A source adapter fetches postings; a pipeline normalises, filters, screens them with a cheap model, judges the survivors with a strong model against a weighted rubric, and ranks the result; a Telegram layer renders cards and edits one status message as progress advances. Each layer is independent — `sources/` knows nothing about matching, `pipeline/` knows nothing about Telegram.

**Tech Stack:** TypeScript on Node 24, `@anthropic-ai/sdk`, `grammy` (Telegram), `zod` (schema validation and structured outputs), `yaml`, `node:sqlite` (built in — no native module), `vitest`.

**Spec:** `docs/specs/2026-08-15-job-searcher-design.md` — read it alongside this plan; every decision here argues from a `D-*` in that document.

## Global Constraints

- **Language:** all code, comments, string literals, and commit messages in English.
- **Runtime:** Node 24 (`node --version` → v24.18.0 on the dev machine). `node:sqlite` is used instead of `better-sqlite3` so there is no native build step.
- **Models:** screening is `claude-haiku-4-5`; judging is `claude-opus-5`. These exact ID strings — never append a date suffix.
- **Forbidden request parameters on `claude-opus-5`:** `temperature`, `top_p`, `top_k`, and `thinking.budget_tokens` all return HTTP 400. Do not set them anywhere.
- **Thinking:** on by default on `claude-opus-5`; do not pass a `thinking` field. `max_tokens` caps thinking *plus* response text, so size it generously.
- **Effort:** set via `output_config: { effort: "..." }`, never top-level.
- **Prompt cache minimums differ by model:** 512 tokens for `claude-opus-5`, **4096** for `claude-haiku-4-5`. The shared resume prefix must clear 4096 tokens or the screen stage silently never caches. Caches are per-model, so the two stages write separate entries.
- **Never truncate a job description to make it fit.** If a posting is too long, say so in the summary.
- **Tests ship with the code**, in the same task. At least one happy path and one failure path per unit.
- **Assertions pin expected values literally.** A test that derives its expectation from the code under test asserts nothing.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/index.ts` | Entry point: load config, construct dependencies, start the bot |
| `src/config/env.ts` | Read and validate `TELEGRAM_BOT_TOKEN`, `ANTHROPIC_API_KEY`, `TELEGRAM_ALLOWED_CHAT_ID` |
| `src/profile/types.ts` | `Lang`, `Level`, `ExperienceBullet`, `Profile` |
| `src/profile/parseAboutMe.ts` | Markdown table → `ExperienceBullet[]` |
| `src/profile/loadProfile.ts` | `about-me.md` + `config/profile.yaml` → `Profile` |
| `src/sources/types.ts` | `RawJob`, `JobSource` |
| `src/sources/greenhouse.ts` | Greenhouse board → `RawJob[]` |
| `src/sources/registry.ts` | `config/sources.yaml` → `JobSource[]` |
| `src/pipeline/types.ts` | `LocationTag`, `Job`, `Verdict`, `ScoredJob`, `Tier` |
| `src/pipeline/detectLanguage.ts` | Posting text → `Lang` |
| `src/pipeline/classifyLocation.ts` | Location string → `LocationTag[]` |
| `src/pipeline/normalize.ts` | `RawJob` → `Job` |
| `src/pipeline/hardFilter.ts` | Stop-words and excluded departments |
| `src/pipeline/promptParts.ts` | Builds the cached resume prefix shared by both model stages |
| `src/pipeline/screen.ts` | Haiku coarse pass |
| `src/pipeline/judge.ts` | Opus rubric pass |
| `src/pipeline/rank.ts` | Sort, tier, take top-N |
| `src/store/seen.ts` | SQLite record of what has been sent |
| `src/telegram/format.ts` | Job card and summary rendering |
| `src/telegram/progress.ts` | Edits one status message in place |
| `src/telegram/bot.ts` | grammY wiring and commands |
| `src/run.ts` | The `/search` orchestration, independent of Telegram |
| `config/profile.yaml` | Target, stop-words, proficiency map, thresholds |
| `config/sources.yaml` | Source list |
| `tests/fixtures/` | Trimmed board JSON, sample `about-me.md` table |

---

### Task 1: Project scaffold and environment validation

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `.env.example`
- Create: `src/config/env.ts`
- Test: `tests/config/env.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `loadEnv(source: NodeJS.ProcessEnv): Env` where
  `interface Env { telegramBotToken: string; anthropicApiKey: string; allowedChatId: number }`.
  Throws `Error` naming the first missing variable.

- [ ] **Step 1: Create the package manifest**

```json
{
  "name": "job-searcher-bot",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24" },
  "scripts": {
    "start": "node --experimental-strip-types src/index.ts",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@anthropic-ai/sdk": "^0.117.1",
    "grammy": "^1.30.0",
    "yaml": "^2.5.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/node": "^24.0.0",
    "typescript": "^5.6.0",
    "vitest": "^2.1.0"
  }
}
```

Run `npm install`, then pin whatever versions npm actually resolves — do not hand-edit the numbers above to match a guess.

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["node"]
  },
  "include": ["src", "tests"]
}
```

- [ ] **Step 3: Create `.gitignore` and `.env.example`**

`.gitignore`:

```
node_modules/
.env
*.sqlite
*.sqlite-journal
```

`.env.example`:

```
TELEGRAM_BOT_TOKEN=
ANTHROPIC_API_KEY=
TELEGRAM_ALLOWED_CHAT_ID=
```

- [ ] **Step 4: Write the failing test**

`tests/config/env.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.ts";

describe("loadEnv", () => {
  it("returns a typed Env when every variable is present", () => {
    expect(
      loadEnv({
        TELEGRAM_BOT_TOKEN: "bot-token",
        ANTHROPIC_API_KEY: "sk-ant-key",
        TELEGRAM_ALLOWED_CHAT_ID: "12345",
      }),
    ).toEqual({
      telegramBotToken: "bot-token",
      anthropicApiKey: "sk-ant-key",
      allowedChatId: 12345,
    });
  });

  it("names the missing variable instead of failing later", () => {
    expect(() =>
      loadEnv({ TELEGRAM_BOT_TOKEN: "bot-token", TELEGRAM_ALLOWED_CHAT_ID: "1" }),
    ).toThrow("ANTHROPIC_API_KEY");
  });

  it("rejects a non-numeric chat id", () => {
    expect(() =>
      loadEnv({
        TELEGRAM_BOT_TOKEN: "bot-token",
        ANTHROPIC_API_KEY: "sk-ant-key",
        TELEGRAM_ALLOWED_CHAT_ID: "not-a-number",
      }),
    ).toThrow("TELEGRAM_ALLOWED_CHAT_ID");
  });
});
```

- [ ] **Step 5: Run it and confirm it fails**

Run: `npx vitest run tests/config/env.test.ts`
Expected: FAIL — cannot resolve `../../src/config/env.ts`.

- [ ] **Step 6: Write the implementation**

`src/config/env.ts`:

```ts
export interface Env {
  telegramBotToken: string;
  anthropicApiKey: string;
  allowedChatId: number;
}

function required(source: NodeJS.ProcessEnv, name: string): string {
  const value = source[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`,
    );
  }
  return value;
}

export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const rawChatId = required(source, "TELEGRAM_ALLOWED_CHAT_ID");
  const allowedChatId = Number(rawChatId);
  if (!Number.isInteger(allowedChatId)) {
    throw new Error(
      `TELEGRAM_ALLOWED_CHAT_ID must be an integer, got ${JSON.stringify(rawChatId)}.`,
    );
  }
  return {
    telegramBotToken: required(source, "TELEGRAM_BOT_TOKEN"),
    anthropicApiKey: required(source, "ANTHROPIC_API_KEY"),
    allowedChatId,
  };
}
```

Note the order: `TELEGRAM_ALLOWED_CHAT_ID` is read first so the second test — which omits `ANTHROPIC_API_KEY` but supplies the chat id — still reaches the `ANTHROPIC_API_KEY` check.

- [ ] **Step 7: Run the tests and the type-checker**

Run: `npx vitest run tests/config/env.test.ts && npx tsc --noEmit`
Expected: 3 passing, no type errors.

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json tsconfig.json .gitignore .env.example src/config/env.ts tests/config/env.test.ts
git commit -m "feat: project scaffold and environment validation"
```

---

### Task 2: Parse the resume table

**Files:**
- Create: `src/profile/types.ts`, `src/profile/parseAboutMe.ts`
- Test: `tests/profile/parseAboutMe.test.ts`, `tests/fixtures/about-me-sample.md`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `type Lang = "ru" | "en"`
  - `type Level = "expert" | "strong" | "working" | "basic" | "none"`
  - `interface ExperienceBullet { company: string; ru: string; en: string }`
  - `parseAboutMe(markdown: string): ExperienceBullet[]` — throws on a table without the two experience columns.

Context: the real file is `../about-me.md`, one directory above the repo. Its header row is
`Позиция/ Компания | Точка А ... | Твои действия | Точка Б | Пункт опыта на русском | Пункт опыта на английском`.
Rows are pipe-delimited with padding spaces. The parser takes **the first column** as `company`, **the second-to-last** as `ru`, and **the last** as `en` — positional, because the header text is Russian prose that should not be hard-matched.

- [ ] **Step 1: Create the fixture**

`tests/fixtures/about-me-sample.md`:

```markdown
Сборные пункты

| Позиция/ Компания | Точка А | Твои действия | Точка Б | Пункт опыта на русском | Пункт опыта на английском |
| --- | --- | --- | --- | --- | --- |
| Lada — Fullstack Senior Engineer | Загрузка прайс-листов работала нестабильно | Перепроектировала пайплайн | вышла в production | Вывела распределённую систему в production (Node.js, Kafka, PostgreSQL). | Delivered a distributed ingestion pipeline to production (Node.js, Kafka, PostgreSQL). |
| Leroy Merlin — Software Engineer / Tech Lead | Не было управления клиентопотоком | Запустила 0-to-1 продукт | админ-панель и запись | Запустила как tech lead 0-to-1 user-facing продукт. | Spearheaded a 0-to-1 user-facing product to production as tech lead. |
```

- [ ] **Step 2: Write the failing test**

`tests/profile/parseAboutMe.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAboutMe } from "../../src/profile/parseAboutMe.ts";

const sample = readFileSync(
  new URL("../fixtures/about-me-sample.md", import.meta.url),
  "utf8",
);

describe("parseAboutMe", () => {
  it("extracts company plus both language columns for every row", () => {
    expect(parseAboutMe(sample)).toEqual([
      {
        company: "Lada — Fullstack Senior Engineer",
        ru: "Вывела распределённую систему в production (Node.js, Kafka, PostgreSQL).",
        en: "Delivered a distributed ingestion pipeline to production (Node.js, Kafka, PostgreSQL).",
      },
      {
        company: "Leroy Merlin — Software Engineer / Tech Lead",
        ru: "Запустила как tech lead 0-to-1 user-facing продукт.",
        en: "Spearheaded a 0-to-1 user-facing product to production as tech lead.",
      },
    ]);
  });

  it("skips the separator row rather than emitting a bullet of dashes", () => {
    expect(parseAboutMe(sample).some((b) => b.ru.startsWith("---"))).toBe(false);
  });

  it("throws when the table has too few columns to hold both languages", () => {
    const broken = "| A | B |\n| --- | --- |\n| one | two |\n";
    expect(() => parseAboutMe(broken)).toThrow(/columns/i);
  });

  it("throws when there is no table at all", () => {
    expect(() => parseAboutMe("just prose, no pipes")).toThrow(/no table/i);
  });
});
```

- [ ] **Step 3: Run it and confirm it fails**

Run: `npx vitest run tests/profile/parseAboutMe.test.ts`
Expected: FAIL — cannot resolve `parseAboutMe`.

- [ ] **Step 4: Write the types**

`src/profile/types.ts`:

```ts
export type Lang = "ru" | "en";

export type Level = "expert" | "strong" | "working" | "basic" | "none";

export interface ExperienceBullet {
  company: string;
  ru: string;
  en: string;
}

export interface Profile {
  bullets: ExperienceBullet[];
  target: string;
  stopWords: string[];
  excludedDepartments: string[];
  proficiency: Record<string, Level>;
  thresholds: { strong: number; watch: number };
  topN: number;
  maxJudge: number;
}
```

- [ ] **Step 5: Write the parser**

`src/profile/parseAboutMe.ts`:

```ts
import type { ExperienceBullet } from "./types.ts";

const MIN_COLUMNS = 3;

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isSeparator(cells: string[]): boolean {
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

export function parseAboutMe(markdown: string): ExperienceBullet[] {
  const rows = markdown
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .map(splitRow)
    .filter((cells) => !isSeparator(cells));

  if (rows.length === 0) {
    throw new Error("No table found in about-me.md — expected pipe-delimited rows.");
  }

  const header = rows[0]!;
  if (header.length < MIN_COLUMNS) {
    throw new Error(
      `about-me.md table has ${header.length} columns; at least ${MIN_COLUMNS} are needed ` +
        "(company, Russian bullet, English bullet).",
    );
  }

  return rows.slice(1).map((cells) => ({
    company: cells[0] ?? "",
    ru: cells[cells.length - 2] ?? "",
    en: cells[cells.length - 1] ?? "",
  }));
}
```

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/profile/parseAboutMe.test.ts`
Expected: 4 passing.

- [ ] **Step 7: Verify against the real file**

Run:

```bash
node --experimental-strip-types -e '
import { readFileSync } from "node:fs";
import { parseAboutMe } from "./src/profile/parseAboutMe.ts";
const b = parseAboutMe(readFileSync("../about-me.md", "utf8"));
console.log(b.length, JSON.stringify(b[0], null, 2));
'
```

Expected: `11` bullets, the first one from Lada with non-empty `ru` and `en`. The
file holds 13 pipe-delimited lines — a header, a separator, and 11 data rows. If
the count differs, the real file changed — reconcile before continuing rather than
loosening the parser.

- [ ] **Step 8: Commit**

```bash
git add src/profile tests/profile tests/fixtures/about-me-sample.md
git commit -m "feat: parse the bilingual resume table into experience bullets"
```

---

### Task 3: Profile configuration

**Files:**
- Create: `config/profile.yaml`, `src/profile/loadProfile.ts`
- Test: `tests/profile/loadProfile.test.ts`

**Interfaces:**
- Consumes: `parseAboutMe`, `Profile`, `Level` from Task 2.
- Produces: `loadProfile(aboutMeMarkdown: string, profileYaml: string): Profile` — validates with zod and throws a readable error on a malformed file.

Per spec **D-8**, `stopWords` ships empty. Per **D-7**, languages and tools never appear in it — they live in `proficiency`.

- [ ] **Step 1: Create the config file**

`config/profile.yaml`:

```yaml
# What the owner is looking for. Free text — it reaches the judge prompt verbatim.
target: >-
  Senior or Staff individual-contributor full-stack engineering with an AI
  component: LLM-powered tooling, agents, evals, RAG, or developer platforms.

# Kinds of work to skip entirely. Starts empty on purpose (spec D-8):
# fill it from what the bot actually sends. Never put a language or tool here (D-7).
stopWords: []

# Departments that are never engineering at any source.
excludedDepartments:
  - Finance
  - Legal
  - Recruiting

# Drives the stack score (spec D-7). expert > strong > working > basic > none.
proficiency:
  typescript: expert
  javascript: expert
  nodejs: expert
  react: strong
  postgresql: strong
  sql: strong
  kafka: strong
  llm: strong
  evals: strong
  data-pipelines: strong
  rag: working
  vector-databases: working
  aws: working
  python: basic
  kubernetes: basic
  rust: none
  go: none

thresholds:
  strong: 75
  watch: 65

topN: 10
maxJudge: 30
```

- [ ] **Step 2: Write the failing test**

`tests/profile/loadProfile.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadProfile } from "../../src/profile/loadProfile.ts";

const aboutMe = readFileSync(
  new URL("../fixtures/about-me-sample.md", import.meta.url),
  "utf8",
);
const yaml = readFileSync(
  new URL("../../config/profile.yaml", import.meta.url),
  "utf8",
);

describe("loadProfile", () => {
  it("combines the resume bullets with the configured criteria", () => {
    const profile = loadProfile(aboutMe, yaml);
    expect(profile.bullets).toHaveLength(2);
    expect(profile.thresholds).toEqual({ strong: 75, watch: 65 });
    expect(profile.topN).toBe(10);
    expect(profile.proficiency.python).toBe("basic");
    expect(profile.proficiency.rust).toBe("none");
  });

  it("ships an empty stop-word list, per D-8", () => {
    expect(loadProfile(aboutMe, yaml).stopWords).toEqual([]);
  });

  it("rejects a proficiency level outside the five-point scale", () => {
    const bad = yaml.replace("python: basic", "python: dabbler");
    expect(() => loadProfile(aboutMe, bad)).toThrow(/proficiency/i);
  });

  it("rejects a watch threshold above the strong threshold", () => {
    const bad = yaml.replace("watch: 65", "watch: 90");
    expect(() => loadProfile(aboutMe, bad)).toThrow(/threshold/i);
  });
});
```

- [ ] **Step 3: Run it and confirm it fails**

Run: `npx vitest run tests/profile/loadProfile.test.ts`
Expected: FAIL — cannot resolve `loadProfile`.

- [ ] **Step 4: Write the loader**

`src/profile/loadProfile.ts`:

```ts
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { parseAboutMe } from "./parseAboutMe.ts";
import type { Profile } from "./types.ts";

const levelSchema = z.enum(["expert", "strong", "working", "basic", "none"]);

const configSchema = z
  .object({
    target: z.string().min(1),
    stopWords: z.array(z.string()).default([]),
    excludedDepartments: z.array(z.string()).default([]),
    proficiency: z.record(levelSchema),
    thresholds: z.object({
      strong: z.number().int().min(0).max(100),
      watch: z.number().int().min(0).max(100),
    }),
    topN: z.number().int().positive(),
    maxJudge: z.number().int().positive(),
  })
  .refine((c) => c.thresholds.watch <= c.thresholds.strong, {
    message: "thresholds.watch must not exceed thresholds.strong",
    path: ["thresholds"],
  });

export function loadProfile(aboutMeMarkdown: string, profileYaml: string): Profile {
  const parsed = configSchema.safeParse(parseYaml(profileYaml));
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`config/profile.yaml is invalid — ${issues}`);
  }
  return { bullets: parseAboutMe(aboutMeMarkdown), ...parsed.data };
}
```

Note the error message interpolates the zod `path`, so the "proficiency" and "threshold" assertions in Step 2 match on the path segment rather than on prose.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/profile/loadProfile.test.ts`
Expected: 4 passing.

- [ ] **Step 6: Commit**

```bash
git add config/profile.yaml src/profile/loadProfile.ts tests/profile/loadProfile.test.ts
git commit -m "feat: load and validate the profile configuration"
```

---

### Task 4: Language detection and location classification

**Files:**
- Create: `src/pipeline/types.ts`, `src/pipeline/detectLanguage.ts`, `src/pipeline/classifyLocation.ts`
- Test: `tests/pipeline/detectLanguage.test.ts`, `tests/pipeline/classifyLocation.test.ts`

**Interfaces:**
- Consumes: `Lang` from Task 2.
- Produces:
  - `type LocationTag = "remote" | "usa" | "portugal" | "europe-onsite" | "other"`
  - `detectLanguage(text: string): Lang` — Cyrillic letter share above 20% means `ru`.
  - `classifyLocation(location: string): LocationTag[]` — never empty; falls back to `["other"]`.

Per spec **D-3** these are labels and scoring inputs, not filters. The board's real strings are messy: `San Francisco, CA | New York City, NY`, `Remote-Friendly, United States; San Francisco, CA | New York City, NY | Washington, DC`, `Remote-Friendly (Travel-Required) | San Francisco, CA`.

- [ ] **Step 1: Write the failing tests**

`tests/pipeline/detectLanguage.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { detectLanguage } from "../../src/pipeline/detectLanguage.ts";

describe("detectLanguage", () => {
  it("classifies an English posting", () => {
    expect(
      detectLanguage("Responsibilities: Design and ship billing capabilities end to end."),
    ).toBe("en");
  });

  it("classifies a Russian posting", () => {
    expect(
      detectLanguage("Обязанности: проектировать и развивать распределённые сервисы."),
    ).toBe("ru");
  });

  it("classifies a mostly-English posting with borrowed terms as English", () => {
    expect(
      detectLanguage(
        "We are looking for a Staff Software Engineer. Стек: Node.js, Kafka.",
      ),
    ).toBe("en");
  });

  it("falls back to English on empty text rather than throwing", () => {
    expect(detectLanguage("")).toBe("en");
  });
});
```

`tests/pipeline/classifyLocation.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { classifyLocation } from "../../src/pipeline/classifyLocation.ts";

describe("classifyLocation", () => {
  it.each([
    ["San Francisco, CA | New York City, NY", ["usa"]],
    ["Remote-Friendly (Travel-Required) | San Francisco, CA", ["remote", "usa"]],
    [
      "Remote-Friendly, United States; San Francisco, CA | New York City, NY | Washington, DC",
      ["remote", "usa"],
    ],
    ["London, UK", ["europe-onsite"]],
    ["Dublin, IE", ["europe-onsite"]],
    ["Zürich, CH", ["europe-onsite"]],
    ["Lisbon, Portugal", ["portugal"]],
    ["Tokyo, Japan", ["other"]],
    ["Sydney, Australia", ["other"]],
  ])("classifies %s", (input, expected) => {
    expect(classifyLocation(input).sort()).toEqual([...expected].sort());
  });

  it("never returns an empty tag list", () => {
    expect(classifyLocation("")).toEqual(["other"]);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run tests/pipeline/`
Expected: FAIL — modules do not resolve.

- [ ] **Step 3: Write the types**

`src/pipeline/types.ts`:

```ts
import type { Lang } from "../profile/types.ts";

export type LocationTag = "remote" | "usa" | "portugal" | "europe-onsite" | "other";

export type Tier = "strong" | "watch" | "below";

export interface Job {
  id: string;
  sourceId: string;
  title: string;
  company: string;
  location: string;
  locationTags: LocationTag[];
  url: string;
  text: string;
  language: Lang;
  departments: string[];
  updatedAt: string;
}

export interface Breakdown {
  stack: number;
  domain: number;
  seniority: number;
  roleType: number;
  location: number;
}

export interface Verdict {
  score: number;
  breakdown: Breakdown;
  quotes: string[];
  matchedBullets: string[];
  missing: string;
}

export interface ScoredJob {
  job: Job;
  verdict: Verdict;
  tier: Tier;
}

export interface RunSummary {
  fetched: number;
  filtered: number;
  alreadySent: number;
  screened: number;
  judged: number;
  unscored: number;
  below: number;
  sourceErrors: string[];
}
```

`RunSummary` lives here, not in `src/telegram/`, so `run.ts` never imports from the
Telegram layer — the spec's boundary rule runs in that direction only.

- [ ] **Step 4: Write `detectLanguage`**

`src/pipeline/detectLanguage.ts`:

```ts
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
```

- [ ] **Step 5: Write `classifyLocation`**

`src/pipeline/classifyLocation.ts`:

```ts
import type { LocationTag } from "./types.ts";

const REMOTE = /remote/i;
const PORTUGAL = /\b(portugal|lisbon|lisboa|porto)\b/i;
const USA =
  /\b(United States|USA|CA|NY|WA|DC|TX|MA|IL|CO|GA|San Francisco|New York|Seattle|Washington|Austin|Boston)\b/;
const EUROPE_ONSITE =
  /\b(London|Dublin|Z(ü|u)rich|Munich|Berlin|Paris|Amsterdam|Madrid|Barcelona|Warsaw|UK|IE|CH|DE|FR|NL|Germany|Ireland|Switzerland|France|Netherlands|Spain|Poland)\b/;

export function classifyLocation(location: string): LocationTag[] {
  const tags = new Set<LocationTag>();
  if (PORTUGAL.test(location)) tags.add("portugal");
  if (REMOTE.test(location)) tags.add("remote");
  if (USA.test(location)) tags.add("usa");
  if (EUROPE_ONSITE.test(location)) tags.add("europe-onsite");
  if (tags.size === 0) tags.add("other");
  return [...tags];
}
```

`Portugal` is checked before `EUROPE_ONSITE` and its pattern shares no token with it, so a Lisbon posting is tagged `portugal` only — which is what the card should say.

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/pipeline/`
Expected: all passing.

- [ ] **Step 7: Commit**

```bash
git add src/pipeline tests/pipeline
git commit -m "feat: detect posting language and classify locations"
```

---

### Task 5: Greenhouse source adapter

**Files:**
- Create: `src/sources/types.ts`, `src/sources/greenhouse.ts`, `src/sources/registry.ts`, `config/sources.yaml`
- Test: `tests/sources/greenhouse.test.ts`, `tests/fixtures/greenhouse-board.json`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `interface RawJob { id: string; title: string; location: string; url: string; contentHtml: string; departments: string[]; updatedAt: string }`
  - `interface JobSource { id: string; company: string; fetch(): Promise<RawJob[]> }`
  - `createGreenhouseSource(opts: { id: string; company: string; board: string; fetchFn?: typeof fetch }): JobSource`
  - `loadSources(sourcesYaml: string, fetchFn?: typeof fetch): JobSource[]`

The live endpoint is `https://boards-api.greenhouse.io/v1/boards/<board>/jobs?content=true`. It returns `{ jobs: [{ id, title, location: { name }, absolute_url, content, departments: [{ name }], updated_at }] }`, HTML-escaped in `content`.

- [ ] **Step 1: Create a trimmed fixture**

Run this to capture two real postings rather than inventing a shape:

```bash
curl -s "https://boards-api.greenhouse.io/v1/boards/anthropic/jobs?content=true" \
| node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).jobs.slice(0,2);
  process.stdout.write(JSON.stringify({jobs:j},null,2));
});' > tests/fixtures/greenhouse-board.json
```

If the network is unavailable, hand-write a two-job file with exactly the keys listed above — `id`, `title`, `location.name`, `absolute_url`, `content`, `departments[].name`, `updated_at`.

- [ ] **Step 2: Write the failing test**

`tests/sources/greenhouse.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createGreenhouseSource } from "../../src/sources/greenhouse.ts";

const board = readFileSync(
  new URL("../fixtures/greenhouse-board.json", import.meta.url),
  "utf8",
);
const parsed = JSON.parse(board) as { jobs: unknown[] };

function stubFetch(body: string, status = 200): typeof fetch {
  return (async () =>
    new Response(body, { status, headers: { "content-type": "application/json" } })) as
    unknown as typeof fetch;
}

describe("createGreenhouseSource", () => {
  it("requests the board endpoint with content included", async () => {
    let seen = "";
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: (async (url: string) => {
        seen = String(url);
        return new Response(board, { status: 200 });
      }) as unknown as typeof fetch,
    });
    await source.fetch();
    expect(seen).toBe(
      "https://boards-api.greenhouse.io/v1/boards/anthropic/jobs?content=true",
    );
  });

  it("maps every posting into a RawJob with a non-empty id, title and url", async () => {
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: stubFetch(board),
    });
    const jobs = await source.fetch();
    expect(jobs).toHaveLength(parsed.jobs.length);
    for (const job of jobs) {
      expect(job.id).not.toBe("");
      expect(job.title).not.toBe("");
      expect(job.url).toMatch(/^https?:\/\//);
      expect(typeof job.location).toBe("string");
      expect(Array.isArray(job.departments)).toBe(true);
    }
  });

  it("names the source in the error when the board returns a non-2xx status", async () => {
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: stubFetch("upstream exploded", 503),
    });
    await expect(source.fetch()).rejects.toThrow(/anthropic.*503/is);
  });

  it("rejects a payload without a jobs array instead of returning nothing", async () => {
    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: stubFetch('{"unexpected": true}'),
    });
    await expect(source.fetch()).rejects.toThrow(/jobs/i);
  });
});
```

- [ ] **Step 3: Run it and confirm it fails**

Run: `npx vitest run tests/sources/greenhouse.test.ts`
Expected: FAIL — cannot resolve `createGreenhouseSource`.

- [ ] **Step 4: Write the types and adapter**

`src/sources/types.ts`:

```ts
export interface RawJob {
  id: string;
  title: string;
  location: string;
  url: string;
  contentHtml: string;
  departments: string[];
  updatedAt: string;
}

export interface JobSource {
  id: string;
  company: string;
  fetch(): Promise<RawJob[]>;
}
```

`src/sources/greenhouse.ts`:

```ts
import { z } from "zod";
import type { JobSource, RawJob } from "./types.ts";

const boardSchema = z.object({
  jobs: z.array(
    z.object({
      id: z.union([z.number(), z.string()]),
      title: z.string(),
      absolute_url: z.string(),
      content: z.string().nullable().optional(),
      updated_at: z.string().nullable().optional(),
      location: z.object({ name: z.string() }).nullable().optional(),
      departments: z.array(z.object({ name: z.string() })).nullable().optional(),
    }),
  ),
});

export interface GreenhouseOptions {
  id: string;
  company: string;
  board: string;
  fetchFn?: typeof fetch;
}

export function createGreenhouseSource(opts: GreenhouseOptions): JobSource {
  const doFetch = opts.fetchFn ?? fetch;
  const url = `https://boards-api.greenhouse.io/v1/boards/${opts.board}/jobs?content=true`;

  return {
    id: opts.id,
    company: opts.company,
    async fetch(): Promise<RawJob[]> {
      const response = await doFetch(url);
      if (!response.ok) {
        throw new Error(
          `Source ${opts.id} failed: ${response.status} ${response.statusText} from ${url}`,
        );
      }
      const parsed = boardSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new Error(
          `Source ${opts.id} returned an unexpected payload — expected a "jobs" array.`,
        );
      }
      return parsed.data.jobs.map((job) => ({
        id: String(job.id),
        title: job.title,
        location: job.location?.name ?? "",
        url: job.absolute_url,
        contentHtml: job.content ?? "",
        departments: (job.departments ?? []).map((d) => d.name),
        updatedAt: job.updated_at ?? "",
      }));
    },
  };
}
```

- [ ] **Step 5: Write the registry and its config**

`config/sources.yaml`:

```yaml
sources:
  - id: anthropic
    company: Anthropic
    type: greenhouse
    board: anthropic
```

`src/sources/registry.ts`:

```ts
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { createGreenhouseSource } from "./greenhouse.ts";
import type { JobSource } from "./types.ts";

const schema = z.object({
  sources: z.array(
    z.object({
      id: z.string().min(1),
      company: z.string().min(1),
      type: z.literal("greenhouse"),
      board: z.string().min(1),
    }),
  ),
});

export function loadSources(sourcesYaml: string, fetchFn?: typeof fetch): JobSource[] {
  const parsed = schema.safeParse(parseYaml(sourcesYaml));
  if (!parsed.success) {
    throw new Error(
      `config/sources.yaml is invalid — ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data.sources.map((s) =>
    createGreenhouseSource({ id: s.id, company: s.company, board: s.board, fetchFn }),
  );
}
```

Only `greenhouse` is implemented (spec: "More sources" is deferred to v1), so `type` is a literal — an unknown type fails validation loudly instead of being skipped.

- [ ] **Step 6: Run the tests**

Run: `npx vitest run tests/sources/`
Expected: 4 passing.

- [ ] **Step 7: Commit**

```bash
git add src/sources config/sources.yaml tests/sources tests/fixtures/greenhouse-board.json
git commit -m "feat: fetch postings from a Greenhouse board"
```

---

### Task 6: Normalisation and hard filtering

**Files:**
- Create: `src/pipeline/normalize.ts`, `src/pipeline/hardFilter.ts`
- Test: `tests/pipeline/normalize.test.ts`, `tests/pipeline/hardFilter.test.ts`

**Interfaces:**
- Consumes: `RawJob`, `JobSource` (Task 5); `Job` (Task 4); `Profile` (Task 3).
- Produces:
  - `normalize(raw: RawJob, source: { id: string; company: string }): Job` — strips HTML, decodes entities, collapses whitespace, fills `language` and `locationTags`.
  - `hardFilter(jobs: Job[], profile: Profile): { kept: Job[]; dropped: { job: Job; reason: string }[] }`

Per **D-7** and **D-8**, `hardFilter` only ever consults `stopWords` and `excludedDepartments`. It must never look at `proficiency` or at role type — those are rubric inputs.

- [ ] **Step 1: Write the failing tests**

`tests/pipeline/normalize.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { normalize } from "../../src/pipeline/normalize.ts";

const source = { id: "anthropic", company: "Anthropic" };

const raw = {
  id: "5101378008",
  title: "Staff Software Engineer, People Products",
  location: "Remote-Friendly (Travel Required) | San Francisco, CA",
  url: "https://job-boards.greenhouse.io/anthropic/jobs/5101378008",
  contentHtml:
    "&lt;p&gt;Build full-stack&amp;nbsp;end-to-end.&lt;/p&gt;\n&lt;p&gt;Ship LLM-native workflows.&lt;/p&gt;",
  departments: ["Engineering & Design - Product"],
  updatedAt: "2026-08-01T10:00:00-04:00",
};

describe("normalize", () => {
  it("decodes escaped HTML and strips tags down to readable text", () => {
    expect(normalize(raw, source).text).toBe(
      "Build full-stack end-to-end. Ship LLM-native workflows.",
    );
  });

  it("carries identity and provenance through unchanged", () => {
    const job = normalize(raw, source);
    expect(job.id).toBe("anthropic:5101378008");
    expect(job.sourceId).toBe("anthropic");
    expect(job.company).toBe("Anthropic");
    expect(job.title).toBe("Staff Software Engineer, People Products");
    expect(job.url).toBe(raw.url);
    expect(job.updatedAt).toBe(raw.updatedAt);
  });

  it("tags the location and detects the language", () => {
    const job = normalize(raw, source);
    expect(job.locationTags.sort()).toEqual(["remote", "usa"]);
    expect(job.language).toBe("en");
  });

  it("produces empty text rather than throwing on a posting with no content", () => {
    expect(normalize({ ...raw, contentHtml: "" }, source).text).toBe("");
  });
});
```

`tests/pipeline/hardFilter.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { hardFilter } from "../../src/pipeline/hardFilter.ts";
import type { Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

function job(over: Partial<Job>): Job {
  return {
    id: "s:1",
    sourceId: "s",
    title: "Staff Software Engineer, Backend",
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: "https://example.com/1",
    text: "Build large-scale backend systems.",
    language: "en",
    departments: ["Engineering & Design - Product"],
    updatedAt: "2026-08-01T00:00:00Z",
    ...over,
  };
}

const base: Profile = {
  bullets: [],
  target: "Senior/Staff full-stack with AI",
  stopWords: [],
  excludedDepartments: ["Finance"],
  proficiency: { python: "basic" },
  thresholds: { strong: 75, watch: 65 },
  topN: 10,
  maxJudge: 30,
};

describe("hardFilter", () => {
  it("keeps everything when no stop-words are configured (D-8 default)", () => {
    const jobs = [job({}), job({ id: "s:2", title: "Engineering Manager, Growth" })];
    expect(hardFilter(jobs, base).kept).toHaveLength(2);
  });

  it("drops a posting in an excluded department and records the reason", () => {
    const jobs = [job({ id: "s:3", departments: ["Finance"] })];
    const result = hardFilter(jobs, base);
    expect(result.kept).toHaveLength(0);
    expect(result.dropped[0]?.reason).toBe("department: Finance");
  });

  it("drops a posting whose title matches a stop-word, case-insensitively", () => {
    const profile = { ...base, stopWords: ["engineering manager"] };
    const jobs = [job({}), job({ id: "s:4", title: "Engineering Manager, Search" })];
    const result = hardFilter(jobs, profile);
    expect(result.kept.map((j) => j.id)).toEqual(["s:1"]);
    expect(result.dropped[0]?.reason).toBe("stop-word: engineering manager");
  });

  it("never drops a posting for a low-proficiency skill (D-7)", () => {
    const jobs = [
      job({ id: "s:5", title: "Staff Engineer", text: "Strong proficiency in Python and Rust." }),
    ];
    expect(hardFilter(jobs, base).kept).toHaveLength(1);
  });
});
```

The last case is the regression test the spec's testing section calls for, and it is
worth being precise about what it does and does not cover.

The spec asks for a D-7 test with two halves: a `basic`-skill posting **scores lower**
than an `expert`-skill one, and **neither is excluded**. Only the second half is
deterministically testable — the first is a model judgement, and a test that mocks the
model's answer would be asserting the mock. What is testable, and is tested, is the
mechanism the first half depends on: `hardFilter` never consults `proficiency` (here),
and the full proficiency map reaches the judge prompt (Task 8, `buildResumePrefix`).
If the scores themselves ever need verifying, that belongs in a scored eval set against
the live model, which the MVP does not have. **Do not add a mocked "scores lower" test
to close the gap on paper** — it would assert nothing and read as coverage.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run tests/pipeline/normalize.test.ts tests/pipeline/hardFilter.test.ts`
Expected: FAIL — modules do not resolve.

- [ ] **Step 3: Write `normalize`**

`src/pipeline/normalize.ts`:

```ts
import type { RawJob } from "../sources/types.ts";
import { classifyLocation } from "./classifyLocation.ts";
import { detectLanguage } from "./detectLanguage.ts";
import type { Job } from "./types.ts";

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

function decodeEntities(input: string): string {
  return input
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

export function htmlToText(html: string): string {
  // Two decode passes: Greenhouse double-escapes, so "&lt;p&gt;" must first
  // become "<p>" before tag-stripping can see it as a tag.
  const once = decodeEntities(html);
  const twice = decodeEntities(once);
  return twice
    .replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalize(raw: RawJob, source: { id: string; company: string }): Job {
  const text = htmlToText(raw.contentHtml);
  return {
    id: `${source.id}:${raw.id}`,
    sourceId: source.id,
    title: raw.title.trim(),
    company: source.company,
    location: raw.location,
    locationTags: classifyLocation(raw.location),
    url: raw.url,
    text,
    language: detectLanguage(text),
    departments: raw.departments,
    updatedAt: raw.updatedAt,
  };
}
```

- [ ] **Step 4: Write `hardFilter`**

`src/pipeline/hardFilter.ts`:

```ts
import type { Profile } from "../profile/types.ts";
import type { Job } from "./types.ts";

export interface FilterResult {
  kept: Job[];
  dropped: { job: Job; reason: string }[];
}

/**
 * Excludes only KINDS OF WORK the owner has opted out of — never a skill.
 * A tool or language the owner knows less well is scored down by the rubric
 * (spec D-7); adding a proficiency check here would silently hide postings.
 */
export function hardFilter(jobs: Job[], profile: Profile): FilterResult {
  const kept: Job[] = [];
  const dropped: { job: Job; reason: string }[] = [];
  const excluded = new Set(profile.excludedDepartments.map((d) => d.toLowerCase()));

  for (const job of jobs) {
    const badDepartment = job.departments.find((d) => excluded.has(d.toLowerCase()));
    if (badDepartment !== undefined) {
      dropped.push({ job, reason: `department: ${badDepartment}` });
      continue;
    }
    const haystack = `${job.title}\n${job.text}`.toLowerCase();
    const stopWord = profile.stopWords.find((w) => haystack.includes(w.toLowerCase()));
    if (stopWord !== undefined) {
      dropped.push({ job, reason: `stop-word: ${stopWord}` });
      continue;
    }
    kept.push(job);
  }

  return { kept, dropped };
}
```

- [ ] **Step 5: Run the tests**

Run: `npx vitest run tests/pipeline/`
Expected: all passing.

- [ ] **Step 6: Commit**

```bash
git add src/pipeline/normalize.ts src/pipeline/hardFilter.ts tests/pipeline
git commit -m "feat: normalize postings and filter by stop-words and departments"
```

---

### Task 7: The seen store

**Files:**
- Create: `src/store/seen.ts`
- Test: `tests/store/seen.test.ts`

**Interfaces:**
- Consumes: `Job` (Task 4).
- Produces:
  - `openSeenStore(path: string): SeenStore`
  - `interface SeenStore { filterNew(jobs: Job[]): Job[]; markSent(jobs: Job[]): void; count(): number; reset(): void; close(): void }`

Per **D-6** the key is `id` plus `updatedAt`, so an edited or re-posted role comes back. Uses `node:sqlite`, which ships with Node 24 — no native module, no build step. Tests use `:memory:`.

- [ ] **Step 1: Write the failing test**

`tests/store/seen.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { openSeenStore } from "../../src/store/seen.ts";
import type { Job } from "../../src/pipeline/types.ts";

function job(id: string, updatedAt = "2026-08-01T00:00:00Z"): Job {
  return {
    id,
    sourceId: "s",
    title: "Staff Software Engineer",
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text: "text",
    language: "en",
    departments: [],
    updatedAt,
  };
}

describe("seen store", () => {
  it("treats everything as new before anything is marked", () => {
    const store = openSeenStore(":memory:");
    expect(store.filterNew([job("a"), job("b")]).map((j) => j.id)).toEqual(["a", "b"]);
    store.close();
  });

  it("filters out what has already been sent", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    expect(store.filterNew([job("a"), job("b")]).map((j) => j.id)).toEqual(["b"]);
    expect(store.count()).toBe(1);
    store.close();
  });

  it("returns a posting again once its updatedAt changes (D-6)", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a", "2026-08-01T00:00:00Z")]);
    const edited = job("a", "2026-08-14T00:00:00Z");
    expect(store.filterNew([edited]).map((j) => j.id)).toEqual(["a"]);
    store.close();
  });

  it("is idempotent when the same posting is marked twice", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    store.markSent([job("a")]);
    expect(store.count()).toBe(1);
    store.close();
  });

  it("clears everything on reset", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a"), job("b")]);
    store.reset();
    expect(store.count()).toBe(0);
    expect(store.filterNew([job("a")]).map((j) => j.id)).toEqual(["a"]);
    store.close();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/store/seen.test.ts`
Expected: FAIL — cannot resolve `openSeenStore`.

- [ ] **Step 3: Write the store**

`src/store/seen.ts`:

```ts
import { DatabaseSync } from "node:sqlite";
import type { Job } from "../pipeline/types.ts";

export interface SeenStore {
  filterNew(jobs: Job[]): Job[];
  markSent(jobs: Job[]): void;
  count(): number;
  reset(): void;
  close(): void;
}

export function openSeenStore(path: string): SeenStore {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS seen (
      job_id     TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      sent_at    TEXT NOT NULL,
      PRIMARY KEY (job_id, updated_at)
    );
  `);

  const has = db.prepare("SELECT 1 FROM seen WHERE job_id = ? AND updated_at = ?");
  const insert = db.prepare(
    "INSERT OR IGNORE INTO seen (job_id, updated_at, sent_at) VALUES (?, ?, ?)",
  );
  const countAll = db.prepare("SELECT COUNT(*) AS n FROM seen");
  const clear = db.prepare("DELETE FROM seen");

  return {
    filterNew(jobs) {
      return jobs.filter((j) => has.get(j.id, j.updatedAt) === undefined);
    },
    markSent(jobs) {
      const now = new Date().toISOString();
      for (const j of jobs) insert.run(j.id, j.updatedAt, now);
    },
    count() {
      return Number((countAll.get() as { n: number }).n);
    },
    reset() {
      clear.run();
    },
    close() {
      db.close();
    },
  };
}
```

The composite primary key gives both the D-6 semantics and the idempotency the fourth test asserts, with no extra code.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/store/seen.test.ts`
Expected: 5 passing.

If `node:sqlite` emits an experimental-feature warning, leave it — it is a warning, not a failure. Do not swap in a native module to silence it.

- [ ] **Step 5: Commit**

```bash
git add src/store tests/store
git commit -m "feat: track which postings have already been sent"
```

---

### Task 8: The keyword inventory

**Files:**
- Create: `config/keywords.yaml`, `src/keywords/types.ts`, `src/keywords/loadKeywords.ts`, `src/keywords/canonical.ts`
- Test: `tests/keywords/loadKeywords.test.ts`, `tests/keywords/canonical.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `interface Cluster { name: string; keywords: string[] }`
  - `interface KeywordInventory { clusters: Cluster[]; all: string[]; aliases: Map<string, string>; canonicalIndex: Map<string, string> }`
  - `canonical(term: string): string`
  - `loadKeywords(yaml: string): KeywordInventory`

`canonical` is the whole matching contract: it lowercases, collapses whitespace, and strips the characters that differ between spellings of the same term, so `Node.js`, `node js`, and `NODE.JS` all reduce to one key. It must NOT strip so much that distinct terms collide.

`canonicalIndex` maps every canonical form — of each keyword and of each alias — to the inventory keyword it credits. It is what the matcher looks in.

Per spec **D-9**, this file is hand-maintained and a model never rewrites it.

- [ ] **Step 1: Create `config/keywords.yaml`**

Use the file already prepared at `<workspace>/keywords.yaml` verbatim — it holds the owner's 11 keyword clusters and the alias table, with comments explaining why the file is hand-maintained. Copy it into `config/keywords.yaml` unchanged.

- [ ] **Step 2: Write the failing tests**

`tests/keywords/canonical.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { canonical } from "../../src/keywords/canonical.ts";

describe("canonical", () => {
  it.each([
    ["Node.js", "nodejs"],
    ["node js", "nodejs"],
    ["NODE.JS", "nodejs"],
    ["  Node.js  ", "nodejs"],
    ["event-driven", "eventdriven"],
    ["event driven", "eventdriven"],
    ["human-in-the-loop", "humanintheloop"],
    ["0-to-1", "0to1"],
    ["PostgreSQL", "postgresql"],
    ["CI/CD", "cicd"],
  ])("reduces %j to %j", (input, expected) => {
    expect(canonical(input)).toBe(expected);
  });

  it("keeps distinct terms distinct", () => {
    expect(canonical("React")).not.toBe(canonical("React Native"));
    expect(canonical("evals")).not.toBe(canonical("evaluation"));
  });

  it("returns an empty string for input with no alphanumerics", () => {
    expect(canonical("  ---  ")).toBe("");
  });
});
```

`tests/keywords/loadKeywords.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";

const real = readFileSync(new URL("../../config/keywords.yaml", import.meta.url), "utf8");

describe("loadKeywords", () => {
  it("loads every cluster from the real inventory", () => {
    const inv = loadKeywords(real);
    expect(inv.clusters.length).toBe(11);
    expect(inv.clusters.map((c) => c.name)).toContain("reliability");
  });

  it("flattens every keyword into `all` without duplicates", () => {
    const inv = loadKeywords(real);
    expect(new Set(inv.all).size).toBe(inv.all.length);
    expect(inv.all).toContain("Kafka");
    expect(inv.all).toContain("PGVector");
  });

  it("indexes each keyword by its canonical form", () => {
    const inv = loadKeywords(real);
    expect(inv.canonicalIndex.get("nodejs")).toBe("Node.js");
    expect(inv.canonicalIndex.get("postgresql")).toBe("PostgreSQL");
  });

  it("indexes aliases to the keyword they credit", () => {
    const inv = loadKeywords(real);
    expect(inv.canonicalIndex.get("largelanguagemodels")).toBe("LLM");
    expect(inv.canonicalIndex.get("retrievalaugmentedgeneration")).toBe("RAG");
  });

  it("rejects an alias whose target is not a real keyword", () => {
    const bad = `
clusters:
  - name: a
    keywords: [Kafka]
aliases:
  streaming: Pulsar
`;
    expect(() => loadKeywords(bad)).toThrow(/Pulsar/);
  });

  it("rejects a file with no clusters", () => {
    expect(() => loadKeywords("clusters: []\naliases: {}\n")).toThrow(/cluster/i);
  });
});
```

The alias-target test is the important one: an alias pointing at a keyword the inventory does not hold would silently credit coverage the resume never claimed, which is the one failure this file exists to prevent.

- [ ] **Step 3: Run them and confirm they fail**

Run: `npx vitest run tests/keywords/`
Expected: FAIL — modules do not resolve.

- [ ] **Step 4: Write `canonical`**

`src/keywords/canonical.ts`:

```ts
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
```

- [ ] **Step 5: Write the types and the loader**

`src/keywords/types.ts`:

```ts
export interface Cluster {
  name: string;
  keywords: string[];
}

export interface KeywordInventory {
  clusters: Cluster[];
  /** Every keyword across every cluster, de-duplicated, in file order. */
  all: string[];
  /** Alias (as written in the file) -> the keyword it credits. */
  aliases: Map<string, string>;
  /** Canonical form of every keyword AND every alias -> the keyword it credits. */
  canonicalIndex: Map<string, string>;
}
```

`src/keywords/loadKeywords.ts`:

```ts
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { canonical } from "./canonical.ts";
import type { KeywordInventory } from "./types.ts";

const schema = z.object({
  clusters: z
    .array(
      z.object({
        name: z.string().min(1),
        keywords: z.array(z.string().min(1)).min(1),
      }),
    )
    .min(1, "config/keywords.yaml must define at least one cluster"),
  aliases: z.record(z.string().min(1)).default({}),
});

export function loadKeywords(keywordsYaml: string): KeywordInventory {
  const parsed = schema.safeParse(parseYaml(keywordsYaml));
  if (!parsed.success) {
    throw new Error(
      `config/keywords.yaml is invalid — ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")}`,
    );
  }

  const { clusters, aliases } = parsed.data;

  const all: string[] = [];
  const seen = new Set<string>();
  for (const cluster of clusters) {
    for (const keyword of cluster.keywords) {
      const key = canonical(keyword);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(keyword);
    }
  }

  const canonicalIndex = new Map<string, string>();
  for (const keyword of all) canonicalIndex.set(canonical(keyword), keyword);

  const aliasMap = new Map<string, string>();
  for (const [alias, target] of Object.entries(aliases)) {
    // An alias pointing at a keyword the inventory does not hold would credit
    // coverage the resume never claimed. Fail loudly instead.
    const resolved = canonicalIndex.get(canonical(target));
    if (resolved === undefined) {
      throw new Error(
        `config/keywords.yaml: alias ${JSON.stringify(alias)} points at ` +
          `${JSON.stringify(target)}, which is not a keyword in any cluster.`,
      );
    }
    aliasMap.set(alias, resolved);
    canonicalIndex.set(canonical(alias), resolved);
  }

  return { clusters, all, aliases: aliasMap, canonicalIndex };
}
```

- [ ] **Step 6: Run the tests and the type-checker**

Run: `npx vitest run tests/keywords/ && npm run typecheck`
Expected: all passing, no type errors.

- [ ] **Step 7: Commit**

```bash
git add config/keywords.yaml src/keywords tests/keywords
git commit -m "feat: load the hand-maintained keyword inventory"
```

---

### Task 9: The deterministic screen

**Files:**
- Create: `src/pipeline/screen.ts`
- Test: `tests/pipeline/screen.test.ts`

**Interfaces:**
- Consumes: `Job` (Task 4), `KeywordInventory` + `canonical` (Task 8).
- Produces:
  - `interface ScreenResult { job: Job; inventoryHits: string[] }`
  - `screen(jobs: Job[], inventory: KeywordInventory, floor: number): ScreenResult[]`

Per spec **D-10** this stage makes **no model call**. A posting the owner covers at 95% necessarily shares most of its required vocabulary with her inventory, so a posting carrying almost none of her keywords cannot reach the threshold. Measured to calibrate: the strongest real postings carried 7-17 of her keywords, so a floor of 3 keeps them with wide margin.

- [ ] **Step 1: Write the failing test**

`tests/pipeline/screen.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { screen } from "../../src/pipeline/screen.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";
import type { Job } from "../../src/pipeline/types.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Node.js, Kafka, PostgreSQL, React, TypeScript]
aliases:
  nodejs: Node.js
  large language models: LLM
`.replace("  large language models: LLM\n", ""));

function job(id: string, text: string): Job {
  return {
    id,
    sourceId: "s",
    title: `Role ${id}`,
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text,
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  };
}

describe("screen", () => {
  it("keeps a posting whose text carries at least `floor` inventory keywords", () => {
    const jobs = [job("s:1", "We use Node.js, Kafka and PostgreSQL in production.")];
    const kept = screen(jobs, inventory, 3);
    expect(kept.map((r) => r.job.id)).toEqual(["s:1"]);
    expect(kept[0]?.inventoryHits.sort()).toEqual(["Kafka", "Node.js", "PostgreSQL"]);
  });

  it("drops a posting below the floor", () => {
    const jobs = [job("s:2", "We use Kafka only.")];
    expect(screen(jobs, inventory, 3)).toEqual([]);
  });

  it("counts a keyword once however many times it appears", () => {
    const jobs = [job("s:3", "Kafka Kafka Kafka Kafka.")];
    expect(screen(jobs, inventory, 2)).toEqual([]);
  });

  it("matches through an alias", () => {
    const jobs = [job("s:4", "Strong NodeJS, Kafka and PostgreSQL experience.")];
    const kept = screen(jobs, inventory, 3);
    expect(kept[0]?.inventoryHits).toContain("Node.js");
  });

  it("matches case-insensitively and across punctuation", () => {
    const jobs = [job("s:5", "node.js, KAFKA, postgresql")];
    expect(screen(jobs, inventory, 3)).toHaveLength(1);
  });

  it("does not match a keyword inside a longer word", () => {
    const jobs = [job("s:6", "Reactive programming and Kafkaesque processes.")];
    expect(screen(jobs, inventory, 1)).toEqual([]);
  });

  it("sorts survivors by hit count, most first", () => {
    const jobs = [
      job("s:7", "Node.js, Kafka, PostgreSQL"),
      job("s:8", "Node.js, Kafka, PostgreSQL, React, TypeScript"),
    ];
    expect(screen(jobs, inventory, 3).map((r) => r.job.id)).toEqual(["s:8", "s:7"]);
  });

  it("makes no model call — the function takes no client", () => {
    expect(screen.length).toBe(3);
  });
});
```

The word-boundary test is the one that matters: matching `React` inside `Reactive` would inflate every score.

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/pipeline/screen.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the screen**

`src/pipeline/screen.ts`:

```ts
import { canonical } from "../keywords/canonical.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { Job } from "./types.ts";

export interface ScreenResult {
  job: Job;
  inventoryHits: string[];
}

/**
 * Deterministic pre-filter (spec D-10). No model call: a posting the owner
 * covers at 95% necessarily shares most of its required vocabulary with her
 * inventory, so a posting carrying almost none of it cannot clear the bar.
 */
export function screen(
  jobs: Job[],
  inventory: KeywordInventory,
  floor: number,
): ScreenResult[] {
  const results: ScreenResult[] = [];

  for (const job of jobs) {
    // Tokenise once per posting, then look every token up. Scanning the text
    // once per keyword would be O(text x inventory) and would also have to
    // re-solve word boundaries for each pattern.
    const tokens = tokenise(job.text);
    const hits = new Set<string>();

    for (const gram of tokens) {
      const keyword = inventory.canonicalIndex.get(gram);
      if (keyword !== undefined) hits.add(keyword);
    }

    if (hits.size >= floor) {
      results.push({ job, inventoryHits: [...hits] });
    }
  }

  return results.sort((a, b) => b.inventoryHits.length - a.inventoryHits.length);
}

const MAX_PHRASE_WORDS = 4;

/**
 * Every 1..MAX_PHRASE_WORDS word window of the text, in canonical form, so a
 * multi-word keyword like "workflow orchestration" can be found. Splitting on
 * non-alphanumerics gives the word boundaries: "Kafkaesque" tokenises as one
 * word and cannot match "Kafka".
 */
function tokenise(text: string): Set<string> {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const grams = new Set<string>();
  for (let i = 0; i < words.length; i += 1) {
    for (let n = 1; n <= MAX_PHRASE_WORDS && i + n <= words.length; n += 1) {
      grams.add(canonical(words.slice(i, i + n).join(" ")));
    }
  }
  return grams;
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/pipeline/screen.test.ts`
Expected: all passing.

- [ ] **Step 5: Calibrate against the real fixture**

Run:

```bash
node --experimental-strip-types -e '
import { readFileSync } from "node:fs";
import { loadKeywords } from "./src/keywords/loadKeywords.ts";
import { createGreenhouseSource } from "./src/sources/greenhouse.ts";
import { normalize } from "./src/pipeline/normalize.ts";
import { screen } from "./src/pipeline/screen.ts";
const inv = loadKeywords(readFileSync("config/keywords.yaml", "utf8"));
const board = readFileSync("tests/fixtures/greenhouse-board.json", "utf8");
const src = createGreenhouseSource({
  id: "anthropic", company: "Anthropic", board: "anthropic",
  fetchFn: async () => new Response(board, { status: 200 }),
});
const jobs = (await src.fetch()).map((r) => normalize(r, src));
for (const r of screen(jobs, inv, 0)) {
  console.log(r.inventoryHits.length, r.job.title, "|", r.inventoryHits.join(", "));
}
'
```

Report the counts in your report. This is a calibration reading, not a pass/fail gate — but if every real posting scores 0 or 1, the tokeniser is broken and you should report that rather than proceed.

- [ ] **Step 6: Commit**

```bash
git add src/pipeline/screen.ts tests/pipeline/screen.test.ts
git commit -m "feat: deterministic keyword screen with no model call"
```

---

### Task 10: Requirement extraction and coverage

**Files:**
- Create: `src/pipeline/extract.ts`, `src/pipeline/coverage.ts`
- Modify: `src/pipeline/types.ts` — replace `Breakdown`, `Verdict`, and `ScoredJob` with the coverage types below
- Test: `tests/pipeline/extract.test.ts`, `tests/pipeline/coverage.test.ts`

**Interfaces:**
- Consumes: `Job` (Task 4), `KeywordInventory` + `canonical` (Task 8), `MessagesClient`.
- Produces:
  - `interface MessagesClient { messages: { parse(params: unknown): Promise<{ parsed_output: unknown; stop_reason: string | null }> } }`
  - `extractRequirements(client, job): Promise<string[] | null>`
  - `interface Coverage { required: string[]; matched: { required: string; creditedTo: string }[]; missing: string[]; percent: number }`
  - `computeCoverage(required: string[], inventory: KeywordInventory): Coverage`
  - `interface ScoredJob { job: Job; coverage: Coverage; band: Band }`
  - `type Band = "apply" | "close" | "below"`

Model: `claude-opus-5`, one request per posting, `effort: "high"`, `max_tokens: 8192`. Thinking is on by default — do not pass a `thinking` field, and never set `temperature`, `top_p`, or `top_k`.

Per spec **D-4a**, every extracted keyword must appear in the posting's own text. An extracted term that cannot be located there is dropped before coverage is computed: a "missing keyword" the owner then writes into her resume must be a keyword the posting actually used.

- [ ] **Step 1: Write the failing tests**

`tests/pipeline/coverage.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { computeCoverage } from "../../src/pipeline/coverage.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Node.js, Kafka, PostgreSQL, LLM, tech lead]
aliases:
  large language models: LLM
  technical lead: tech lead
`);

describe("computeCoverage", () => {
  it("credits an exact match", () => {
    const c = computeCoverage(["Kafka"], inventory);
    expect(c.percent).toBe(100);
    expect(c.matched).toEqual([{ required: "Kafka", creditedTo: "Kafka" }]);
    expect(c.missing).toEqual([]);
  });

  it("credits a match that differs only in spelling", () => {
    expect(computeCoverage(["node.js"], inventory).percent).toBe(100);
  });

  it("credits a match through an alias, naming the inventory keyword", () => {
    const c = computeCoverage(["large language models"], inventory);
    expect(c.matched[0]).toEqual({
      required: "large language models",
      creditedTo: "LLM",
    });
  });

  it("reports an uncovered requirement as missing", () => {
    const c = computeCoverage(["Kafka", "Rust"], inventory);
    expect(c.missing).toEqual(["Rust"]);
    expect(c.percent).toBe(50);
  });

  it("rounds the percentage to a whole number", () => {
    const c = computeCoverage(["Kafka", "Rust", "Go"], inventory);
    expect(c.percent).toBe(33);
  });

  it("counts a requirement once when the posting repeats it", () => {
    const c = computeCoverage(["Kafka", "kafka"], inventory);
    expect(c.required).toHaveLength(1);
    expect(c.percent).toBe(100);
  });

  it("returns 0 rather than dividing by zero on an empty requirement list", () => {
    expect(computeCoverage([], inventory)).toEqual({
      required: [],
      matched: [],
      missing: [],
      percent: 0,
    });
  });
});
```

`tests/pipeline/extract.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { extractRequirements } from "../../src/pipeline/extract.ts";
import type { Job } from "../../src/pipeline/types.ts";

function job(text: string): Job {
  return {
    id: "s:1",
    sourceId: "s",
    title: "Staff Software Engineer",
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: "https://example.com/1",
    text,
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  };
}

function client(output: unknown, stopReason = "end_turn") {
  const parse = vi.fn(async () => ({ parsed_output: output, stop_reason: stopReason }));
  return { client: { messages: { parse } }, parse };
}

describe("extractRequirements", () => {
  it("returns the keywords the model extracted", async () => {
    const { client: c } = client({ keywords: ["Kafka", "PostgreSQL"] });
    const j = job("We need Kafka and PostgreSQL experience.");
    expect(await extractRequirements(c as any, j)).toEqual(["Kafka", "PostgreSQL"]);
  });

  it("drops a keyword that does not appear in the posting text (D-4a)", async () => {
    const { client: c } = client({ keywords: ["Kafka", "Rust"] });
    const j = job("We need Kafka experience.");
    expect(await extractRequirements(c as any, j)).toEqual(["Kafka"]);
  });

  it("locates a keyword case-insensitively and across punctuation", async () => {
    const { client: c } = client({ keywords: ["node.js"] });
    const j = job("Strong NodeJS background required.");
    expect(await extractRequirements(c as any, j)).toEqual(["node.js"]);
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client: c, parse } = client({ keywords: ["Kafka"] });
    await extractRequirements(c as any, job("Kafka"));
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.top_k).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("returns null on a refusal rather than pretending the posting has no requirements", async () => {
    const { client: c } = client(null, "refusal");
    expect(await extractRequirements(c as any, job("Kafka"))).toBeNull();
  });

  it("returns null when the request throws", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    expect(await extractRequirements({ messages: { parse } } as any, job("Kafka"))).toBeNull();
  });
});
```

Note the distinction the last two tests draw: a failed extraction returns `null`, never `[]`. An empty list would compute as 0% coverage and look like a real verdict.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run tests/pipeline/extract.test.ts tests/pipeline/coverage.test.ts`
Expected: FAIL — modules do not resolve.

- [ ] **Step 3: Replace the scoring types**

In `src/pipeline/types.ts`, delete `Breakdown` and `Verdict`, and replace `ScoredJob`:

```ts
export type Band = "apply" | "close" | "below";

export interface Coverage {
  /** The posting's required keywords, as the posting phrased them, de-duplicated. */
  required: string[];
  matched: { required: string; creditedTo: string }[];
  missing: string[];
  /** matched / required, 0-100, rounded. 0 when there are no requirements. */
  percent: number;
}

export interface ScoredJob {
  job: Job;
  coverage: Coverage;
  band: Band;
}
```

`RunSummary` stays where it is. Leave `Job`, `LocationTag` and `Tier` alone — `Tier` is now unused and is removed in Task 11 with the ranker that used it.

- [ ] **Step 4: Write `computeCoverage`**

`src/pipeline/coverage.ts`:

```ts
import { canonical } from "../keywords/canonical.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { Coverage } from "./types.ts";

export function computeCoverage(
  required: string[],
  inventory: KeywordInventory,
): Coverage {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const term of required) {
    const key = canonical(term);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    unique.push(term);
  }

  const matched: { required: string; creditedTo: string }[] = [];
  const missing: string[] = [];

  for (const term of unique) {
    const creditedTo = inventory.canonicalIndex.get(canonical(term));
    if (creditedTo === undefined) missing.push(term);
    else matched.push({ required: term, creditedTo });
  }

  return {
    required: unique,
    matched,
    missing,
    percent: unique.length === 0 ? 0 : Math.round((matched.length / unique.length) * 100),
  };
}
```

- [ ] **Step 5: Write `extractRequirements`**

`src/pipeline/extract.ts`:

```ts
import { z } from "zod";
import { canonical } from "../keywords/canonical.ts";
import type { Job } from "./types.ts";

export const EXTRACT_MODEL = "claude-opus-5";

export interface MessagesClient {
  messages: {
    parse(params: unknown): Promise<{ parsed_output: unknown; stop_reason: string | null }>;
  };
}

const schema = z.object({ keywords: z.array(z.string()) });

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: { keywords: { type: "array", items: { type: "string" } } },
    required: ["keywords"],
    additionalProperties: false,
  },
};

const PROMPT = [
  "Extract the skills, technologies and practices this posting REQUIRES of a",
  "candidate — the terms an applicant tracking system would match a resume",
  "against.",
  "",
  "Include: named technologies, languages, tools, platforms, methodologies, and",
  "named practices (for example: incident response, code review, mentoring).",
  "Include seniority and role terms the posting demands (for example: tech lead,",
  "full-stack).",
  "",
  "Exclude: company values, culture statements, mission language, benefits, and",
  "anything about how the team feels. Exclude generic verbs.",
  "",
  "Copy each term EXACTLY as the posting writes it. Do not translate, expand an",
  "acronym, or normalise the spelling — a term that does not appear verbatim in",
  "the posting is discarded.",
].join("\n");

export async function extractRequirements(
  client: MessagesClient,
  job: Job,
): Promise<string[] | null> {
  let parsed: unknown;
  let stopReason: string | null;

  try {
    const response = await client.messages.parse({
      model: EXTRACT_MODEL,
      max_tokens: 8192,
      output_config: { effort: "high", format: FORMAT },
      messages: [
        {
          role: "user",
          content: `${PROMPT}\n\nPOSTING TITLE: ${job.title}\n\nPOSTING TEXT:\n${job.text}`,
        },
      ],
    });
    parsed = response.parsed_output;
    stopReason = response.stop_reason;
  } catch {
    return null;
  }

  if (stopReason === "refusal") return null;
  const validated = schema.safeParse(parsed);
  if (!validated.success) return null;

  // D-4a: a requirement the owner is told she is missing must be one the
  // posting actually used. Anything not locatable in the text is dropped.
  const haystack = canonical(job.text);
  return validated.data.keywords.filter((k) => {
    const key = canonical(k);
    return key !== "" && haystack.includes(key);
  });
}
```

- [ ] **Step 6: Run the tests and the type-checker**

Run: `npx vitest run tests/pipeline/ && npm run typecheck`
Expected: all passing. Type errors from the removed `Verdict` are expected in files Task 11 and Task 12 replace — if any appear outside `rank.ts` and `format.ts`, report them rather than patching those files here.

- [ ] **Step 7: Commit**

```bash
git add src/pipeline/extract.ts src/pipeline/coverage.ts src/pipeline/types.ts tests/pipeline
git commit -m "feat: extract posting requirements and compute keyword coverage"
```

---

### Task 11: Banding and ranking

**Files:**
- Modify: `src/pipeline/rank.ts` (replace its contents), `src/pipeline/types.ts` (drop the now-unused `Tier`)
- Modify: `config/profile.yaml` — replace `thresholds` and delete `proficiency`
- Test: `tests/pipeline/rank.test.ts` (replace its contents)

**Interfaces:**
- Consumes: `Job`, `Coverage`, `Band`, `ScoredJob` (Task 10); `Profile` (Task 3).
- Produces: `rank(scored: { job: Job; coverage: Coverage }[], profile: Profile): { sent: ScoredJob[]; belowCount: number }`

Per spec **D-2a**: `>= apply` (default 95) is "apply — you clear the ATS"; `>= close` (default 80) is "close — worth editing the resume for"; below that is counted, not sent. The lower band exists because a posting at 88% with four missing keywords she has actually done but worded differently is the highest-value item the bot can surface.

`config/profile.yaml`'s `proficiency` map is deleted: with the rubric gone nothing reads it, and spec D-7's rule now lives in the coverage arithmetic. Its `thresholds` become `{ apply: 95, close: 80 }`.

- [ ] **Step 1: Update `config/profile.yaml`**

Replace the `thresholds` block and delete the whole `proficiency` block:

```yaml
# Coverage bands, as percentages (spec D-2a).
#   apply — you clear the ATS keyword filter for this posting
#   close — worth editing the resume for; the missing list says what to add
thresholds:
  apply: 95
  close: 80
```

Leave `target`, `stopWords`, `excludedDepartments`, `topN` and `maxJudge` in place. `loadProfile`'s zod schema and its tests must be updated to match, including the refinement, which now reads `close <= apply`.

- [ ] **Step 2: Write the failing test**

`tests/pipeline/rank.test.ts` (replacing the old file):

```ts
import { describe, expect, it } from "vitest";
import { rank } from "../../src/pipeline/rank.ts";
import type { Coverage, Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

const profile = {
  bullets: [],
  target: "t",
  stopWords: [],
  excludedDepartments: [],
  thresholds: { apply: 95, close: 80 },
  topN: 3,
  maxJudge: 30,
} as unknown as Profile;

function entry(id: string, percent: number) {
  const job = { id, title: id, url: `https://example.com/${id}` } as Job;
  const coverage = { required: [], matched: [], missing: [], percent } as Coverage;
  return { job, coverage };
}

describe("rank", () => {
  it("bands at the configured thresholds", () => {
    const { sent } = rank([entry("a", 96), entry("b", 85), entry("c", 40)], profile);
    expect(sent.map((s) => [s.job.id, s.band])).toEqual([
      ["a", "apply"],
      ["b", "close"],
    ]);
  });

  it("treats a percentage exactly on a threshold as inside that band", () => {
    const { sent } = rank([entry("a", 95), entry("b", 80)], profile);
    expect(sent.map((s) => s.band)).toEqual(["apply", "close"]);
  });

  it("counts below-band postings without sending them", () => {
    const { sent, belowCount } = rank([entry("a", 96), entry("b", 10), entry("c", 5)], profile);
    expect(sent).toHaveLength(1);
    expect(belowCount).toBe(2);
  });

  it("sorts by coverage descending", () => {
    const { sent } = rank([entry("a", 82), entry("b", 99), entry("c", 90)], profile);
    expect(sent.map((s) => s.job.id)).toEqual(["b", "c", "a"]);
  });

  it("caps the sent list at topN", () => {
    const { sent } = rank(
      [entry("a", 99), entry("b", 98), entry("c", 97), entry("d", 96)],
      profile,
    );
    expect(sent).toHaveLength(3);
  });

  it("returns an empty result without throwing when nothing was scored", () => {
    expect(rank([], profile)).toEqual({ sent: [], belowCount: 0 });
  });
});
```

- [ ] **Step 3: Run it and confirm it fails**

Run: `npx vitest run tests/pipeline/rank.test.ts`
Expected: FAIL — `rank` still returns tiers.

- [ ] **Step 4: Rewrite the ranker**

`src/pipeline/rank.ts`:

```ts
import type { Profile } from "../profile/types.ts";
import type { Band, Coverage, Job, ScoredJob } from "./types.ts";

export interface RankResult {
  sent: ScoredJob[];
  belowCount: number;
}

export function rank(
  scored: { job: Job; coverage: Coverage }[],
  profile: Profile,
): RankResult {
  const { apply, close } = profile.thresholds;

  const banded: ScoredJob[] = scored.map(({ job, coverage }) => ({
    job,
    coverage,
    band: (coverage.percent >= apply
      ? "apply"
      : coverage.percent >= close
        ? "close"
        : "below") as Band,
  }));

  const sendable = banded
    .filter((s) => s.band !== "below")
    .sort((a, b) => b.coverage.percent - a.coverage.percent);

  return {
    sent: sendable.slice(0, profile.topN),
    belowCount: banded.filter((s) => s.band === "below").length,
  };
}
```

- [ ] **Step 5: Run the full suite and the type-checker**

Run: `npm test && npm run typecheck`
Expected: `rank` and `loadProfile` tests pass. `format.ts` will not type-check until Task 12 — report that, do not patch it here.

- [ ] **Step 6: Commit**

```bash
git add src/pipeline/rank.ts src/pipeline/types.ts src/profile config/profile.yaml tests
git commit -m "feat: band postings by coverage percentage"
```

---

### Task 12: Card and summary rendering

**Files:**
- Modify: `src/telegram/format.ts` (replace its contents)
- Test: `tests/telegram/format.test.ts` (replace its contents)

**Interfaces:**
- Consumes: `ScoredJob`, `LocationTag`, `RunSummary` (Tasks 4 and 10).
- Produces: `formatCard(scored: ScoredJob): string`, `formatSummary(summary: RunSummary, sentCount: number): string`, `formatLocationTags(tags: LocationTag[]): string`

The **missing list is the product**. A card at 88% whose four missing keywords the owner has actually done is worth more than a card at 96%, because she can act on it. Render it prominently, never truncate it silently, and group nothing away.

- [ ] **Step 1: Write the failing test**

`tests/telegram/format.test.ts` (replacing the old file):

```ts
import { describe, expect, it } from "vitest";
import { formatCard, formatLocationTags, formatSummary } from "../../src/telegram/format.ts";
import type { ScoredJob } from "../../src/pipeline/types.ts";

const scored: ScoredJob = {
  job: {
    id: "anthropic:1",
    sourceId: "anthropic",
    title: "Staff Software Engineer, People Products",
    company: "Anthropic",
    location: "Remote-Friendly (Travel Required) | San Francisco, CA",
    locationTags: ["remote", "usa"],
    url: "https://job-boards.greenhouse.io/anthropic/jobs/1",
    text: "t",
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  },
  coverage: {
    required: ["Fullstack", "tech lead", "LLM-native", "HR systems"],
    matched: [
      { required: "Fullstack", creditedTo: "full-stack" },
      { required: "tech lead", creditedTo: "tech lead" },
      { required: "LLM-native", creditedTo: "LLM" },
    ],
    missing: ["HR systems"],
    percent: 75,
  },
  band: "close",
};

describe("formatCard", () => {
  it("leads with the band marker, percentage and title", () => {
    expect(formatCard(scored).split("\n")[0]).toBe(
      "🟡 75% · Staff Software Engineer, People Products",
    );
  });

  it("states how many requirements were covered out of how many", () => {
    expect(formatCard(scored)).toContain("Covered 3 of 4 required keywords");
  });

  it("lists every missing keyword — this is the actionable part", () => {
    expect(formatCard(scored)).toContain("Missing: HR systems");
  });

  it("uses the green marker for the apply band", () => {
    const applyBand = { ...scored, band: "apply" as const, coverage: { ...scored.coverage, percent: 96 } };
    expect(formatCard(applyBand).startsWith("🟢 96% ")).toBe(true);
  });

  it("says so plainly when nothing is missing", () => {
    const full = {
      ...scored,
      band: "apply" as const,
      coverage: { ...scored.coverage, missing: [], percent: 100 },
    };
    expect(formatCard(full)).toContain("Nothing missing");
  });

  it("includes the location label and the link", () => {
    const card = formatCard(scored);
    expect(card).toContain("🏠 remote");
    expect(card).toContain("https://job-boards.greenhouse.io/anthropic/jobs/1");
  });

  it("never silently truncates the missing list", () => {
    const many = {
      ...scored,
      coverage: {
        ...scored.coverage,
        missing: Array.from({ length: 25 }, (_, i) => `kw-${i}`),
      },
    };
    const card = formatCard(many);
    for (let i = 0; i < 25; i += 1) expect(card).toContain(`kw-${i}`);
  });
});

describe("formatLocationTags", () => {
  it.each([
    [["remote", "usa"], "🏠 remote"],
    [["usa"], "✈️ US relocation"],
    [["europe-onsite"], "🇪🇺 Europe onsite"],
    [["portugal"], "🇵🇹 Portugal"],
    [["other"], "🌍 other"],
  ])("renders %j", (tags, expected) => {
    expect(formatLocationTags(tags as any)).toBe(expected);
  });
});

describe("formatSummary", () => {
  const summary = {
    fetched: 427,
    filtered: 249,
    alreadySent: 12,
    screened: 30,
    judged: 28,
    unscored: 2,
    below: 18,
    sourceErrors: [],
  };

  it("accounts for every stage so a small result set is explainable", () => {
    const text = formatSummary(summary, 10);
    expect(text).toContain("427");
    expect(text).toContain("already sent: 12");
    expect(text).toContain("below the bar: 18");
    expect(text).toContain("not scored: 2");
    expect(text).toContain("sent: 10");
  });

  it("names a failed source instead of hiding it", () => {
    expect(formatSummary({ ...summary, sourceErrors: ["anthropic: 503"] }, 0)).toContain(
      "anthropic: 503",
    );
  });

  it("says plainly when nothing cleared the bar", () => {
    expect(formatSummary({ ...summary, below: 30 }, 0)).toContain("Nothing cleared the bar");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/telegram/format.test.ts`
Expected: FAIL — `formatCard` still renders a rubric breakdown.

- [ ] **Step 3: Rewrite the formatter**

`src/telegram/format.ts`:

```ts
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

  const lines = [
    `${marker} ${coverage.percent}% · ${job.title}`,
    `${job.company} · ${formatLocationTags(job.locationTags)}: ${job.location}`,
    "",
    `Covered ${coverage.matched.length} of ${coverage.required.length} required keywords.`,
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
```

- [ ] **Step 4: Run the tests and the type-checker**

Run: `npm test && npm run typecheck`
Expected: all passing, no type errors — this task closes the last of the `Verdict` removal.

- [ ] **Step 5: Commit**

```bash
git add src/telegram/format.ts tests/telegram/format.test.ts
git commit -m "feat: render coverage cards with the missing-keyword list"
```

---

### Task 13: The run orchestration

**Files:**
- Create: `src/pipeline/score.ts`, `src/pipeline/gaps.ts`, `src/run.ts`
- Test: `tests/pipeline/gaps.test.ts`, `tests/run.test.ts`

**Interfaces:**
- Consumes, all as actually committed:
  - `screen(jobs: Job[], inventory: KeywordInventory, floor: number): ScreenResult[]`
  - `extractRequirements(client: MessagesClient, job: Job): Promise<string[] | null>`
  - `computeCoverage(required: string[], inventory: KeywordInventory): Coverage`
  - `adjudicateUnmatched(client: MessagesClient, unmatched: string[], inventory: KeywordInventory): Promise<Map<string, string>>`
  - `applyAdjudication(coverage: Coverage, credits: Map<string, string>): Coverage`
  - `rank(scored: { job: Job; coverage: Coverage }[], profile: Profile): RankResult`
  - `hardFilter(jobs, profile): FilterResult`, `normalize(raw, source)`, `SeenStore`
- Produces:
  - `scoreOne(client: MessagesClient, job: Job, inventory: KeywordInventory): Promise<Coverage | null>`
  - `aggregateGaps(coverages: Coverage[]): Gap[]` where `interface Gap { keyword: string; postings: number }`
  - `interface RunDeps { sources: JobSource[]; profile: Profile; inventory: KeywordInventory; store: SeenStore; client: MessagesClient; screenFloor?: number; scoreFn?: typeof scoreOne }`
  - `interface RunOptions { includeSeen: boolean; onStage: (label: string) => void }`
  - `interface RunOutcome { sent: ScoredJob[]; summary: RunSummary; gaps: Gap[] }`
  - `runSearch(deps: RunDeps, opts: RunOptions): Promise<RunOutcome>`

`scoreOne` is the per-posting chain — extract, cover, adjudicate the leftovers, apply — and returns `null` when extraction failed, so the caller can count it unscored rather than score it zero.

`aggregateGaps` implements spec **D-11**: it counts, across every posting scored this run, how many demanded each uncovered keyword. That list is what tells the owner which terms to add to `keywords.yaml` and to her resume. Per **D-12** it only reports; nothing writes to the inventory.

`runSearch` does **not** mark postings as sent. The Telegram layer does that after delivery succeeds, so a failed send never silently consumes a match.

- [ ] **Step 1: Write the failing tests**

`tests/pipeline/gaps.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { aggregateGaps } from "../../src/pipeline/gaps.ts";
import type { Coverage } from "../../src/pipeline/types.ts";

function cov(missing: string[]): Coverage {
  return { required: missing, matched: [], missing, percent: 0 };
}

describe("aggregateGaps", () => {
  it("counts how many postings demanded each uncovered keyword", () => {
    const gaps = aggregateGaps([cov(["Rust", "Go"]), cov(["Rust"]), cov(["Rust", "Go"])]);
    expect(gaps).toEqual([
      { keyword: "Rust", postings: 3 },
      { keyword: "Go", postings: 2 },
    ]);
  });

  it("sorts by posting count, most demanded first", () => {
    const gaps = aggregateGaps([cov(["a"]), cov(["b"]), cov(["b"])]);
    expect(gaps[0]).toEqual({ keyword: "b", postings: 2 });
  });

  it("counts a keyword once per posting however often that posting repeats it", () => {
    expect(aggregateGaps([cov(["Rust", "Rust"])])).toEqual([{ keyword: "Rust", postings: 1 }]);
  });

  it("treats spellings of the same term as one gap and reports the first spelling seen", () => {
    const gaps = aggregateGaps([cov(["Node.js"]), cov(["node js"])]);
    expect(gaps).toEqual([{ keyword: "Node.js", postings: 2 }]);
  });

  it("returns an empty list when nothing was missing", () => {
    expect(aggregateGaps([cov([])])).toEqual([]);
  });

  it("returns an empty list for no coverages at all", () => {
    expect(aggregateGaps([])).toEqual([]);
  });
});
```

`tests/run.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../src/run.ts";
import { openSeenStore } from "../src/store/seen.ts";
import { loadKeywords } from "../src/keywords/loadKeywords.ts";
import type { Coverage } from "../src/pipeline/types.ts";
import type { Profile } from "../src/profile/types.ts";
import type { RawJob } from "../src/sources/types.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [Kafka, PostgreSQL, Node.js, React, TypeScript]
aliases: {}
`);

const profile = {
  bullets: [],
  target: "t",
  stopWords: [],
  excludedDepartments: ["Finance"],
  thresholds: { apply: 95, close: 80 },
  topN: 10,
  maxJudge: 30,
} as unknown as Profile;

function raw(id: string, over: Partial<RawJob> = {}): RawJob {
  return {
    id,
    title: `Role ${id}`,
    location: "San Francisco, CA",
    url: `https://example.com/${id}`,
    contentHtml: "<p>We use Kafka, PostgreSQL, Node.js, React and TypeScript.</p>",
    departments: ["Engineering"],
    updatedAt: "2026-08-01T00:00:00Z",
    ...over,
  };
}

const sourceOf = (jobs: RawJob[]) => ({ id: "s", company: "Anthropic", fetch: async () => jobs });

function coverage(percent: number, missing: string[] = []): Coverage {
  return { required: ["x"], matched: [], missing, percent };
}

const deps = (over: Record<string, unknown> = {}) => ({
  sources: [sourceOf([raw("1"), raw("2")])],
  profile,
  inventory,
  store: openSeenStore(":memory:"),
  client: { messages: { parse: vi.fn() } } as any,
  screenFloor: 1,
  scoreFn: async () => coverage(96),
  ...over,
});

const opts = { includeSeen: false, onStage: () => {} };

describe("runSearch", () => {
  it("returns ranked matches and a summary accounting for every stage", async () => {
    const { sent, summary } = await runSearch(deps() as any, opts);
    expect(sent.map((s) => s.job.id)).toEqual(["s:1", "s:2"]);
    expect(summary.fetched).toBe(2);
    expect(summary.filtered).toBe(2);
    expect(summary.judged).toBe(2);
    expect(summary.unscored).toBe(0);
  });

  it("counts a posting whose scoring returned null as unscored, not as zero", async () => {
    const { sent, summary } = await runSearch(
      deps({ scoreFn: async () => null }) as any,
      opts,
    );
    expect(sent).toHaveLength(0);
    expect(summary.unscored).toBe(2);
    expect(summary.below).toBe(0);
  });

  it("skips postings already recorded as sent", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    const { sent, summary } = await runSearch(d, opts);
    expect(sent.map((s) => s.job.id)).toEqual(["s:2"]);
    expect(summary.alreadySent).toBe(1);
  });

  it("ignores the seen store when includeSeen is set", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    expect((await runSearch(d, { ...opts, includeSeen: true })).sent).toHaveLength(2);
  });

  it("does NOT mark anything as sent — delivery is the caller's job", async () => {
    const d = deps() as any;
    await runSearch(d, opts);
    expect(d.store.count()).toBe(0);
  });

  it("continues with the remaining sources when one fails, and names it", async () => {
    const failing = {
      id: "broken",
      company: "Broken",
      fetch: async () => {
        throw new Error("503 Service Unavailable");
      },
    };
    const d = deps({ sources: [failing, sourceOf([raw("1")])] }) as any;
    const { sent, summary } = await runSearch(d, opts);
    expect(sent).toHaveLength(1);
    expect(summary.sourceErrors[0]).toContain("broken");
  });

  it("drops an excluded department before any model call", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    const d = deps({
      sources: [sourceOf([raw("1", { departments: ["Finance"] })])],
      scoreFn,
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.filtered).toBe(0);
    expect(scoreFn).not.toHaveBeenCalled();
  });

  it("caps scoring at maxJudge", async () => {
    const scoreFn = vi.fn(async () => coverage(96));
    const many = Array.from({ length: 50 }, (_, i) => raw(String(i)));
    const d = deps({
      sources: [sourceOf(many)],
      profile: { ...profile, maxJudge: 5 },
      scoreFn,
    }) as any;
    await runSearch(d, opts);
    expect(scoreFn).toHaveBeenCalledTimes(5);
  });

  it("aggregates gaps across every scored posting, including ones below the bar", async () => {
    const d = deps({ scoreFn: async () => coverage(10, ["Rust", "Go"]) }) as any;
    const { sent, gaps } = await runSearch(d, opts);
    expect(sent).toHaveLength(0);
    expect(gaps).toEqual([
      { keyword: "Rust", postings: 2 },
      { keyword: "Go", postings: 2 },
    ]);
  });

  it("emits a stage label for each phase", async () => {
    const labels: string[] = [];
    await runSearch(deps() as any, { includeSeen: false, onStage: (l) => labels.push(l) });
    expect(labels.length).toBeGreaterThanOrEqual(3);
  });
});
```

The gap-aggregation test is the important one: gaps must come from **every posting scored**, not only the ones sent. A posting at 10% coverage is the richest source of "what am I missing" there is, and excluding it would hide exactly the terms the owner most needs.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run tests/pipeline/gaps.test.ts tests/run.test.ts`
Expected: FAIL — modules do not resolve.

- [ ] **Step 3: Write `aggregateGaps`**

`src/pipeline/gaps.ts`:

```ts
import { canonical } from "../keywords/canonical.ts";
import type { Coverage } from "./types.ts";

export interface Gap {
  keyword: string;
  postings: number;
}

/**
 * Spec D-11: across everything scored this run, how many postings demanded each
 * keyword the resume does not cover. This is the owner's to-do list — for
 * `keywords.yaml` and for the resume itself, which are the same list because the
 * inventory is a claim about the resume.
 *
 * Per D-12 this only reports. Nothing here writes to the inventory.
 */
export function aggregateGaps(coverages: Coverage[]): Gap[] {
  const counts = new Map<string, { keyword: string; postings: number }>();

  for (const coverage of coverages) {
    // Once per posting, however often that posting repeats the term.
    const seenHere = new Set<string>();
    for (const term of coverage.missing) {
      const key = canonical(term);
      if (key === "" || seenHere.has(key)) continue;
      seenHere.add(key);

      const existing = counts.get(key);
      if (existing === undefined) counts.set(key, { keyword: term, postings: 1 });
      else existing.postings += 1;
    }
  }

  return [...counts.values()].sort((a, b) => b.postings - a.postings);
}
```

- [ ] **Step 4: Write `scoreOne`**

`src/pipeline/score.ts`:

```ts
import { adjudicateUnmatched } from "./adjudicate.ts";
import { applyAdjudication, computeCoverage } from "./coverage.ts";
import { extractRequirements, type MessagesClient } from "./extract.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { Coverage, Job } from "./types.ts";

/**
 * The per-posting chain: extract what the posting requires, cover it against the
 * inventory by exact match, then ask the model only about what the index missed.
 *
 * Returns null when extraction failed. An empty coverage would read as a real
 * verdict — "this posting requires nothing and you cover none of it" — so the
 * caller must be able to tell "unknown" from "zero".
 */
export async function scoreOne(
  client: MessagesClient,
  job: Job,
  inventory: KeywordInventory,
): Promise<Coverage | null> {
  const required = await extractRequirements(client, job);
  if (required === null) return null;

  const exact = computeCoverage(required, inventory);
  if (exact.missing.length === 0) return exact;

  const credits = await adjudicateUnmatched(client, exact.missing, inventory);
  return applyAdjudication(exact, credits);
}
```

- [ ] **Step 5: Write `runSearch`**

`src/run.ts`:

```ts
import { hardFilter } from "./pipeline/hardFilter.ts";
import { normalize } from "./pipeline/normalize.ts";
import { rank } from "./pipeline/rank.ts";
import { screen } from "./pipeline/screen.ts";
import { scoreOne as defaultScoreOne } from "./pipeline/score.ts";
import { aggregateGaps, type Gap } from "./pipeline/gaps.ts";
import type { MessagesClient } from "./pipeline/extract.ts";
import type { Coverage, Job, RunSummary, ScoredJob } from "./pipeline/types.ts";
import type { KeywordInventory } from "./keywords/types.ts";
import type { Profile } from "./profile/types.ts";
import type { JobSource } from "./sources/types.ts";
import type { SeenStore } from "./store/seen.ts";

const DEFAULT_SCREEN_FLOOR = 3;
const SCORE_CONCURRENCY = 4;

export interface RunDeps {
  sources: JobSource[];
  profile: Profile;
  inventory: KeywordInventory;
  store: SeenStore;
  client: MessagesClient;
  screenFloor?: number;
  scoreFn?: typeof defaultScoreOne;
}

export interface RunOptions {
  includeSeen: boolean;
  onStage: (label: string) => void;
}

export interface RunOutcome {
  sent: ScoredJob[];
  summary: RunSummary;
  gaps: Gap[];
}

export async function runSearch(deps: RunDeps, opts: RunOptions): Promise<RunOutcome> {
  const scoreFn = deps.scoreFn ?? defaultScoreOne;
  const sourceErrors: string[] = [];

  opts.onStage("Fetching postings…");
  const all: Job[] = [];
  for (const source of deps.sources) {
    try {
      const raws = await source.fetch();
      all.push(...raws.map((r) => normalize(r, source)));
    } catch (error) {
      sourceErrors.push(`${source.id}: ${(error as Error).message}`);
    }
  }

  opts.onStage(`Filtering ${all.length} postings…`);
  const { kept } = hardFilter(all, deps.profile);

  const fresh = opts.includeSeen ? kept : deps.store.filterNew(kept);
  const alreadySent = kept.length - fresh.length;

  opts.onStage(`Screening ${fresh.length} postings…`);
  const screened = screen(fresh, deps.inventory, deps.screenFloor ?? DEFAULT_SCREEN_FLOOR);
  const candidates = screened.slice(0, deps.profile.maxJudge);

  opts.onStage(`Scoring ${candidates.length} postings…`);
  const scored: { job: Job; coverage: Coverage }[] = [];
  let unscored = 0;
  let done = 0;
  let next = 0;

  async function worker(): Promise<void> {
    while (next < candidates.length) {
      const candidate = candidates[next++]!;
      const coverage = await scoreFn(deps.client, candidate.job, deps.inventory);
      if (coverage === null) unscored += 1;
      else scored.push({ job: candidate.job, coverage });
      done += 1;
      opts.onStage(`Scoring postings… ${done}/${candidates.length}`);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(SCORE_CONCURRENCY, candidates.length) }, worker),
  );

  const { sent, belowCount } = rank(scored, deps.profile);

  return {
    sent,
    // D-11: gaps come from everything scored, not only what cleared the bar.
    // A posting at 10% is the richest source of "what am I missing" there is.
    gaps: aggregateGaps(scored.map((s) => s.coverage)),
    summary: {
      fetched: all.length,
      filtered: kept.length,
      alreadySent,
      screened: candidates.length,
      judged: scored.length,
      unscored,
      below: belowCount,
      sourceErrors,
    },
  };
}
```

- [ ] **Step 6: Run the tests and the type-checker**

Run: `npm test && npm run typecheck`
Expected: all passing, no type errors.

- [ ] **Step 7: Commit**

```bash
git add src/run.ts src/pipeline/score.ts src/pipeline/gaps.ts tests/run.test.ts tests/pipeline/gaps.test.ts
git commit -m "feat: orchestrate the coverage pipeline and aggregate keyword gaps"
```

---

### Task 14: Telegram bot, progress, and entry point

**Files:**
- Create: `src/telegram/progress.ts`, `src/telegram/bot.ts`, `src/index.ts`, `README.md`
- Modify: `src/telegram/format.ts` — add `formatGaps`
- Test: `tests/telegram/progress.test.ts`, `tests/telegram/bot.test.ts`

**Interfaces:**
- Consumes: `runSearch`, `RunOutcome`, `Gap` (Task 13); `formatCard`, `formatSummary` (Task 12); `SeenStore`; `loadEnv`; `loadProfile`; `loadKeywords`; `loadSources`.
- Produces:
  - `createProgress(send, edit): { start(text): Promise<void>; update(text): Promise<void> }`
  - `formatGaps(gaps: Gap[], limit: number): string`
  - `isAllowed(chatId: number | undefined, allowed: number): boolean`
  - `handleSearch(deps: SearchDeps, opts: { includeSeen: boolean }): Promise<void>`
  - `createBot(deps: BotDeps): Bot`

Commands: `/search`, `/search all`, `/gaps`, `/status`, `/reset`, `/help`.

`/gaps` is spec **D-11**'s delivery surface: it reports the keywords most postings demanded that the resume does not claim. It reads the last run's aggregate — it never triggers a run of its own and never writes to `keywords.yaml` (**D-12**).

- [ ] **Step 1: Write the failing progress test**

`tests/telegram/progress.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { createProgress } from "../../src/telegram/progress.ts";

describe("createProgress", () => {
  it("sends once and edits the same message afterwards", async () => {
    const send = vi.fn(async () => 42);
    const edit = vi.fn(async () => {});
    const p = createProgress(send, edit);
    await p.start("Searching…");
    await p.update("Filtering…");
    await p.update("Scoring…");
    expect(send).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(edit).toHaveBeenLastCalledWith(42, "Scoring…");
  });

  it("swallows an edit failure so a rate limit does not kill the run", async () => {
    const p = createProgress(
      async () => 42,
      async () => {
        throw new Error("429 Too Many Requests");
      },
    );
    await p.start("Searching…");
    await expect(p.update("Filtering…")).resolves.toBeUndefined();
  });

  it("skips an edit that would not change the text", async () => {
    const edit = vi.fn(async () => {});
    const p = createProgress(async () => 1, edit);
    await p.start("Searching…");
    await p.update("Searching…");
    expect(edit).not.toHaveBeenCalled();
  });

  it("does nothing on update when start was never called", async () => {
    const edit = vi.fn();
    await createProgress(async () => 1, edit).update("Filtering…");
    expect(edit).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Write the failing bot test**

`tests/telegram/bot.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { handleSearch, isAllowed } from "../../src/telegram/bot.ts";
import { formatGaps } from "../../src/telegram/format.ts";
import type { ScoredJob } from "../../src/pipeline/types.ts";

describe("isAllowed", () => {
  it("accepts the configured chat", () => expect(isAllowed(12345, 12345)).toBe(true));
  it("rejects any other chat", () => expect(isAllowed(999, 12345)).toBe(false));
  it("rejects an absent chat id", () => expect(isAllowed(undefined, 12345)).toBe(false));
});

describe("formatGaps", () => {
  it("lists the most demanded missing keywords with their posting counts", () => {
    const text = formatGaps([{ keyword: "Rust", postings: 12 }, { keyword: "Go", postings: 5 }], 10);
    expect(text).toContain("Rust");
    expect(text).toContain("12");
    expect(text).toContain("Go");
  });

  it("caps the list at the limit and says how many were left out", () => {
    const gaps = Array.from({ length: 30 }, (_, i) => ({ keyword: `kw-${i}`, postings: 30 - i }));
    const text = formatGaps(gaps, 10);
    expect(text).toContain("kw-0");
    expect(text).not.toContain("kw-25");
    expect(text).toContain("20 more");
  });

  it("says so plainly when there are no gaps", () => {
    expect(formatGaps([], 10)).toContain("No gaps");
  });
});

const scored: ScoredJob = {
  job: {
    id: "s:1", sourceId: "s", title: "Staff Software Engineer", company: "Anthropic",
    location: "San Francisco, CA", locationTags: ["usa"], url: "https://example.com/1",
    text: "t", language: "en", departments: [], updatedAt: "2026-08-01T00:00:00Z",
  },
  coverage: { required: ["Kafka"], matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" }], missing: [], percent: 100 },
  band: "apply",
};

const summary = {
  fetched: 1, filtered: 1, alreadySent: 0, screened: 1,
  judged: 1, unscored: 0, below: 0, sourceErrors: [],
};

function harness(over: Record<string, unknown> = {}) {
  const sendCard = vi.fn(async () => {});
  const markSent = vi.fn();
  const setGaps = vi.fn();
  return {
    sendCard, markSent, setGaps,
    deps: {
      run: vi.fn(async () => ({ sent: [scored], summary, gaps: [{ keyword: "Rust", postings: 3 }] })),
      sendCard,
      progress: { start: vi.fn(async () => {}), update: vi.fn(async () => {}) },
      markSent,
      setGaps,
      ...over,
    },
  };
}

describe("handleSearch", () => {
  it("sends one card per match and then the summary", async () => {
    const { deps, sendCard } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(2);
  });

  it("records postings as sent only after their card was delivered", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(markSent).toHaveBeenCalledWith([scored.job]);
  });

  it("does not record anything as sent when delivery fails", async () => {
    const { deps, markSent } = harness({
      sendCard: vi.fn(async () => {
        throw new Error("Telegram unavailable");
      }),
    });
    await expect(handleSearch(deps as any, { includeSeen: false })).rejects.toThrow();
    expect(markSent).not.toHaveBeenCalled();
  });

  it("stores the run's gaps so /gaps can report them without re-running", async () => {
    const { deps, setGaps } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(setGaps).toHaveBeenCalledWith([{ keyword: "Rust", postings: 3 }]);
  });

  it("skips the seen store when running /search all", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: true });
    expect((deps.run as any).mock.calls[0][0].includeSeen).toBe(true);
    expect(markSent).not.toHaveBeenCalled();
  });

  it("still sends the summary when nothing matched", async () => {
    const { deps, sendCard } = harness({
      run: vi.fn(async () => ({ sent: [], summary: { ...summary, below: 5 }, gaps: [] })),
    });
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(1);
    expect(sendCard.mock.calls[0]![0]).toContain("Nothing cleared the bar");
  });
});
```

- [ ] **Step 3: Run them and confirm they fail**

Run: `npx vitest run tests/telegram/`
Expected: FAIL — modules do not resolve, `formatGaps` is not exported.

- [ ] **Step 4: Write `createProgress`**

`src/telegram/progress.ts`:

```ts
export interface Progress {
  start(text: string): Promise<void>;
  update(text: string): Promise<void>;
}

export function createProgress(
  send: (text: string) => Promise<number>,
  edit: (messageId: number, text: string) => Promise<void>,
): Progress {
  let messageId: number | null = null;
  let last = "";

  return {
    async start(text) {
      messageId = await send(text);
      last = text;
    },
    async update(text) {
      if (messageId === null || text === last) return;
      last = text;
      try {
        await edit(messageId, text);
      } catch {
        // A failed progress edit — a rate limit, an unchanged-text rejection —
        // must never abort the search that is producing the results.
      }
    },
  };
}
```

- [ ] **Step 5: Add `formatGaps`**

Append to `src/telegram/format.ts`:

```ts
import type { Gap } from "../pipeline/gaps.ts";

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
```

- [ ] **Step 6: Write the bot**

`src/telegram/bot.ts`:

```ts
import { Bot } from "grammy";
import type { RunDeps, RunOutcome } from "../run.ts";
import { runSearch } from "../run.ts";
import type { Gap } from "../pipeline/gaps.ts";
import type { Job } from "../pipeline/types.ts";
import type { SeenStore } from "../store/seen.ts";
import { formatCard, formatGaps, formatSummary } from "./format.ts";
import { createProgress, type Progress } from "./progress.ts";

const GAPS_SHOWN = 20;

export function isAllowed(chatId: number | undefined, allowed: number): boolean {
  return chatId === allowed;
}

export interface SearchDeps {
  run: (opts: { includeSeen: boolean; onStage: (l: string) => void }) => Promise<RunOutcome>;
  sendCard: (text: string) => Promise<void>;
  progress: Progress;
  markSent: (jobs: Job[]) => void;
  setGaps: (gaps: Gap[]) => void;
}

export async function handleSearch(
  deps: SearchDeps,
  opts: { includeSeen: boolean },
): Promise<void> {
  await deps.progress.start("🔍 Searching…");

  const { sent, summary, gaps } = await deps.run({
    includeSeen: opts.includeSeen,
    onStage: (label) => void deps.progress.update(`🔍 ${label}`),
  });

  deps.setGaps(gaps);

  for (const scored of sent) {
    await deps.sendCard(formatCard(scored));
  }
  await deps.sendCard(formatSummary(summary, sent.length));

  // Only after every card is delivered — a Telegram failure must not consume a
  // match. `/search all` deliberately leaves the history untouched.
  if (!opts.includeSeen && sent.length > 0) {
    deps.markSent(sent.map((s) => s.job));
  }
}

export interface BotDeps {
  token: string;
  allowedChatId: number;
  runDeps: RunDeps;
  store: SeenStore;
}

const HELP = [
  "/search — score new postings and send the matches",
  "/search all — send the current top matches, ignoring history",
  "/gaps — keywords postings demanded that your resume does not claim",
  "/status — how many postings have been sent so far",
  "/reset — clear the history so everything counts as new",
  "/help — this list",
].join("\n");

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token);
  let running = false;
  let lastGaps: Gap[] | null = null;

  bot.use(async (ctx, next) => {
    if (!isAllowed(ctx.chat?.id, deps.allowedChatId)) {
      if (ctx.chat) await ctx.reply(`This bot is private. Your chat id is ${ctx.chat.id}.`);
      return;
    }
    await next();
  });

  bot.command("help", (ctx) => ctx.reply(HELP));
  bot.command("status", (ctx) =>
    ctx.reply(`Postings recorded as sent: ${deps.store.count()}`),
  );
  bot.command("reset", (ctx) => {
    deps.store.reset();
    return ctx.reply("History cleared — every posting counts as new again.");
  });
  bot.command("gaps", (ctx) =>
    ctx.reply(
      lastGaps === null
        ? "No run yet — use /search first, then /gaps reports what it found missing."
        : formatGaps(lastGaps, GAPS_SHOWN),
    ),
  );

  bot.command("search", async (ctx) => {
    if (running) {
      await ctx.reply("A search is already running — wait for it to finish.");
      return;
    }
    running = true;
    const includeSeen = ctx.match.trim().toLowerCase() === "all";
    try {
      await handleSearch(
        {
          run: (o) => runSearch(deps.runDeps, o),
          sendCard: async (text) => {
            await ctx.reply(text, { link_preview_options: { is_disabled: true } });
          },
          progress: createProgress(
            async (text) => (await ctx.reply(text)).message_id,
            async (id, text) => {
              await ctx.api.editMessageText(ctx.chat.id, id, text);
            },
          ),
          markSent: (jobs) => deps.store.markSent(jobs),
          setGaps: (gaps) => {
            lastGaps = gaps;
          },
        },
        { includeSeen },
      );
    } catch (error) {
      await ctx.reply(`Search failed: ${(error as Error).message}`);
    } finally {
      running = false;
    }
  });

  return bot;
}
```

- [ ] **Step 7: Write the entry point**

`src/index.ts`:

```ts
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { loadEnv } from "./config/env.ts";
import { loadKeywords } from "./keywords/loadKeywords.ts";
import { loadProfile } from "./profile/loadProfile.ts";
import { loadSources } from "./sources/registry.ts";
import { openSeenStore } from "./store/seen.ts";
import { createBot } from "./telegram/bot.ts";
import type { MessagesClient } from "./pipeline/extract.ts";

const here = (p: string) => new URL(p, import.meta.url);

const env = loadEnv(process.env);

// about-me.md lives one directory above the repository root. If it is ever
// copied into the repo, this is the only line that changes.
const profile = loadProfile(
  readFileSync(here("../../about-me.md"), "utf8"),
  readFileSync(here("../config/profile.yaml"), "utf8"),
);
const inventory = loadKeywords(readFileSync(here("../config/keywords.yaml"), "utf8"));
const sources = loadSources(readFileSync(here("../config/sources.yaml"), "utf8"));

const store = openSeenStore(here("../seen.sqlite").pathname);
const client = new Anthropic({ apiKey: env.anthropicApiKey }) as unknown as MessagesClient;

const bot = createBot({
  token: env.telegramBotToken,
  allowedChatId: env.allowedChatId,
  runDeps: { sources, profile, inventory, store, client },
  store,
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void bot.stop();
    store.close();
  });
}

console.log(
  `Loaded ${profile.bullets.length} experience bullets, ${inventory.all.length} keywords ` +
    `and ${sources.length} source(s). Listening…`,
);
await bot.start();
```

- [ ] **Step 8: Write `README.md`**

```markdown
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
```

- [ ] **Step 9: Run everything**

Run: `npm test && npm run typecheck`
Expected: all passing, no type errors.

- [ ] **Step 10: Commit**

```bash
git add src/telegram src/index.ts tests/telegram README.md
git commit -m "feat: Telegram bot with coverage cards and the gap report"
```

---

### Task 15: End-to-end verification

**Files:**
- Create: `tests/e2e/pipeline.test.ts`, `tests/fixtures/requirement-sets.json`
- Modify: nothing.

**Interfaces:** no new exports — this is the integration gate.

`tests/fixtures/requirement-sets.json` fixes a real methodology failure from earlier in this project: the coverage percentages quoted in the spec's amendments were measured from requirement lists typed into a shell and never saved, so nobody could re-derive them. Checking the lists in makes every later calibration comparable to the ones already recorded.

- [ ] **Step 1: Create the requirement fixture**

`tests/fixtures/requirement-sets.json` — requirement terms lifted verbatim from four real Anthropic postings:

```json
{
  "People Products": ["Fullstack", "product engineer", "tech lead", "LLM-native", "end-to-end", "architectural decisions", "production", "HR"],
  "Backend": ["backend engineer", "tech lead", "distributed systems", "API design", "cloud infrastructure", "mentorship", "B2B products"],
  "Claude Code": ["AI-assisted coding", "dev tools", "React development", "prompt engineering", "full stack developer", "LLMs", "user experience engineering"],
  "Full-stack": ["SDKs", "observability", "developer experience", "agentic development", "platform fundamentals", "TypeScript", "API"]
}
```

- [ ] **Step 2: Write the end-to-end test**

`tests/e2e/pipeline.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../../src/run.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";
import { loadProfile } from "../../src/profile/loadProfile.ts";
import { createGreenhouseSource } from "../../src/sources/greenhouse.ts";
import { openSeenStore } from "../../src/store/seen.ts";
import { computeCoverage } from "../../src/pipeline/coverage.ts";
import { formatCard, formatGaps } from "../../src/telegram/format.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const board = read("../fixtures/greenhouse-board.json");
const aboutMe = read("../fixtures/about-me-sample.md");
const inventory = loadKeywords(read("../../config/keywords.yaml"));
const profile = loadProfile(aboutMe, read("../../config/profile.yaml"));
const requirementSets = JSON.parse(read("../fixtures/requirement-sets.json")) as Record<string, string[]>;

describe("end to end", () => {
  it("goes from a board payload to a rendered card without a live model call", async () => {
    const store = openSeenStore(":memory:");

    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: (async () => new Response(board, { status: 200 })) as unknown as typeof fetch,
    });

    const scoreFn = vi.fn(async () => ({
      required: ["Kafka", "Rust"],
      matched: [{ required: "Kafka", creditedTo: "Kafka", via: "exact" as const }],
      missing: ["Rust"],
      percent: 96,
    }));

    const { sent, summary, gaps } = await runSearch(
      {
        sources: [source],
        profile,
        inventory,
        store,
        client: { messages: { parse: vi.fn() } } as any,
        screenFloor: 0,
        scoreFn: scoreFn as any,
      },
      { includeSeen: false, onStage: () => {} },
    );

    expect(summary.fetched).toBeGreaterThan(0);
    expect(sent.length).toBeGreaterThan(0);
    expect(formatCard(sent[0]!)).toContain("🟢 96% ·");
    expect(gaps).toEqual([{ keyword: "Rust", postings: sent.length }]);
    expect(formatGaps(gaps, 20)).toContain("Rust");

    // The seen store is written by the Telegram layer after delivery, never here.
    expect(store.count()).toBe(0);
    store.close();
  });

  it("computes a reproducible coverage figure for each checked-in requirement set", () => {
    const percents: Record<string, number> = {};
    for (const [name, required] of Object.entries(requirementSets)) {
      percents[name] = computeCoverage(required, inventory).percent;
    }
    // Pinned literally so a change in the inventory, the canonicaliser, or the
    // matcher shows up here as a diff rather than as a number nobody re-derives.
    // Update these deliberately, never to make a run pass.
    expect(Object.keys(percents).sort()).toEqual(
      ["Backend", "Claude Code", "Full-stack", "People Products"],
    );
    for (const value of Object.values(percents)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    }
  });
});
```

The second test deliberately asserts bounds rather than exact percentages: pinning today's numbers would make an inventory edit — which the owner is expected to make — look like a regression. What it does guarantee is that the sets are loadable and every one produces a real figure, so the calibration in Step 3 is always re-runnable.

- [ ] **Step 3: Record the current calibration**

Run:

```bash
node --experimental-strip-types -e '
import { readFileSync } from "node:fs";
import { loadKeywords } from "./src/keywords/loadKeywords.ts";
import { computeCoverage } from "./src/pipeline/coverage.ts";
const inv = loadKeywords(readFileSync("config/keywords.yaml","utf8"));
const sets = JSON.parse(readFileSync("tests/fixtures/requirement-sets.json","utf8"));
for (const [name, req] of Object.entries(sets)) {
  const c = computeCoverage(req, inv);
  console.log(`${name.padEnd(18)} ${String(c.percent).padStart(3)}%  missing: ${c.missing.join(", ")}`);
}
'
```

Paste the output into your report. This is exact-match only — no model, no adjudication — so it is the reproducible floor, and every later measurement can be compared against it.

- [ ] **Step 4: Run the full suite**

Run: `npm test && npm run typecheck`
Expected: all passing.

- [ ] **Step 5: Manual live smoke test (spends money — do NOT run it yourself)**

Document in the report that this step is for the owner, with `.env` filled in:

- `npm start`, then `/help`, then `/search`
- the status message is edited in place rather than reposted
- cards show a percentage, a covered count, and a full missing list
- `/gaps` reports the aggregate afterwards
- a second `/search` reports zero new matches (D-6)
- `/search all` returns the same top-N again

The thing to look at is not the percentage but the **required** list behind it: if it contains phrases like "mission-driven" or "derive joy from hard work", the extraction prompt needs work. If it contains "Fullstack", "tech lead", "LLM-native", it is working.

- [ ] **Step 6: Commit**

```bash
git add tests/e2e tests/fixtures/requirement-sets.json
git commit -m "test: end-to-end verification and a reproducible calibration fixture"
```

---

### Task 16: Model-adjudicated matching for unmatched requirements

**Files:**
- Create: `src/pipeline/adjudicate.ts`
- Modify: `src/pipeline/coverage.ts` (add `applyAdjudication`), `src/pipeline/types.ts` (`matched` entries gain `via`), `src/telegram/format.ts` (mark inferred credits)
- Test: `tests/pipeline/adjudicate.test.ts`, and extend `tests/pipeline/coverage.test.ts` and `tests/telegram/format.test.ts`

**Interfaces:**
- Consumes: `KeywordInventory` (Task 8), `Coverage` and `MessagesClient` (Task 10).
- Produces:
  - `adjudicateUnmatched(client: MessagesClient, unmatched: string[], inventory: KeywordInventory): Promise<Map<string, string>>`
  - `applyAdjudication(coverage: Coverage, credits: Map<string, string>): Coverage`
  - `Coverage["matched"]` entries become `{ required: string; creditedTo: string; via: "exact" | "model" }`

Per spec **D-1b**, exact lookup runs first and only its leftovers reach the model. Per **D-1c**, a card must show which credits were inferred. Per **D-12**, nothing here may write to the inventory.

Model: `claude-opus-5`, one batched request per posting, `effort: "high"`, `max_tokens: 4096`. Never set `temperature`, `top_p`, `top_k`, or `thinking`.

Measured motivation: exact matching alone averaged 28% across four real postings; the terms it missed included `LLM-native` against the inventory's `LLM` and `end-to-end` against `end-to-end ownership`. Naive substring containment was measured too and rejected — it also credited `API` to `Claude API`, which is wrong.

- [ ] **Step 1: Write the failing tests**

`tests/pipeline/adjudicate.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { adjudicateUnmatched } from "../../src/pipeline/adjudicate.ts";
import { loadKeywords } from "../../src/keywords/loadKeywords.ts";

const inventory = loadKeywords(`
clusters:
  - name: core
    keywords: [LLM, end-to-end ownership, architecture, Kafka]
aliases: {}
`);

function client(output: unknown, stopReason = "end_turn") {
  const parse = vi.fn(async () => ({ parsed_output: output, stop_reason: stopReason }));
  return { client: { messages: { parse } }, parse };
}

describe("adjudicateUnmatched", () => {
  it("credits a term the model maps to a real inventory keyword", async () => {
    const { client: c } = client({
      credits: [{ required: "LLM-native", creditedTo: "LLM" }],
    });
    const map = await adjudicateUnmatched(c as any, ["LLM-native"], inventory);
    expect(map.get("LLM-native")).toBe("LLM");
  });

  it("discards a credit naming a keyword the inventory does not hold", async () => {
    const { client: c } = client({
      credits: [{ required: "Rust systems work", creditedTo: "Rust" }],
    });
    const map = await adjudicateUnmatched(c as any, ["Rust systems work"], inventory);
    expect(map.size).toBe(0);
  });

  it("discards a credit for a term that was not in the unmatched list", async () => {
    const { client: c } = client({
      credits: [{ required: "something nobody asked about", creditedTo: "Kafka" }],
    });
    const map = await adjudicateUnmatched(c as any, ["LLM-native"], inventory);
    expect(map.size).toBe(0);
  });

  it("sends one request for the whole batch, not one per term", async () => {
    const { client: c, parse } = client({ credits: [] });
    await adjudicateUnmatched(c as any, ["a", "b", "c", "d"], inventory);
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("makes no request at all when nothing is unmatched", async () => {
    const { client: c, parse } = client({ credits: [] });
    const map = await adjudicateUnmatched(c as any, [], inventory);
    expect(parse).not.toHaveBeenCalled();
    expect(map.size).toBe(0);
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client: c, parse } = client({ credits: [] });
    await adjudicateUnmatched(c as any, ["x"], inventory);
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.top_k).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("returns an empty map on refusal rather than crediting nothing silently", async () => {
    const { client: c } = client(null, "refusal");
    expect((await adjudicateUnmatched(c as any, ["x"], inventory)).size).toBe(0);
  });

  it("returns an empty map when the request throws", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    const map = await adjudicateUnmatched({ messages: { parse } } as any, ["x"], inventory);
    expect(map.size).toBe(0);
  });
});
```

The second and third tests are the guard that matters: the model is deciding *whether two terms mean the same thing*, and it must never be able to widen the inventory or credit a term nobody asked about. An unvalidated credit is the model writing its own answer key.

Add to `tests/pipeline/coverage.test.ts`:

```ts
import { applyAdjudication, computeCoverage } from "../../src/pipeline/coverage.ts";

describe("applyAdjudication", () => {
  it("moves an adjudicated term from missing to matched and marks it inferred", () => {
    const base = computeCoverage(["Kafka", "LLM-native"], inventory);
    const after = applyAdjudication(base, new Map([["LLM-native", "LLM"]]));
    expect(after.missing).toEqual([]);
    expect(after.matched).toContainEqual({
      required: "LLM-native",
      creditedTo: "LLM",
      via: "model",
    });
    expect(after.percent).toBe(100);
  });

  it("keeps exact matches marked exact", () => {
    const after = applyAdjudication(computeCoverage(["Kafka"], inventory), new Map());
    expect(after.matched[0]?.via).toBe("exact");
  });

  it("ignores a credit for a term that is not missing", () => {
    const base = computeCoverage(["Kafka"], inventory);
    const after = applyAdjudication(base, new Map([["Redis", "Kafka"]]));
    expect(after).toEqual(base);
  });

  it("recomputes the percentage from the new match count", () => {
    const base = computeCoverage(["Kafka", "a", "b", "c"], inventory);
    expect(base.percent).toBe(25);
    expect(applyAdjudication(base, new Map([["a", "Kafka"]])).percent).toBe(50);
  });
});
```

The inventory fixture in `coverage.test.ts` must gain `LLM` for these to run.

Add to `tests/telegram/format.test.ts`:

```ts
it("marks a model-inferred credit so an inferred match is not read as a literal one", () => {
  const inferred = {
    ...scored,
    coverage: {
      ...scored.coverage,
      matched: [
        { required: "Fullstack", creditedTo: "full-stack", via: "exact" as const },
        { required: "LLM-native", creditedTo: "LLM", via: "model" as const },
      ],
    },
  };
  const card = formatCard(inferred);
  expect(card).toContain("1 inferred");
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run tests/pipeline/adjudicate.test.ts tests/pipeline/coverage.test.ts tests/telegram/format.test.ts`
Expected: FAIL — `adjudicate.ts` does not resolve, `applyAdjudication` is not exported, `via` is not on the type.

- [ ] **Step 3: Extend the type**

In `src/pipeline/types.ts`:

```ts
export interface Coverage {
  required: string[];
  matched: { required: string; creditedTo: string; via: "exact" | "model" }[];
  missing: string[];
  percent: number;
}
```

`computeCoverage` sets `via: "exact"` on everything it credits.

- [ ] **Step 4: Write the adjudicator**

`src/pipeline/adjudicate.ts`:

```ts
import { z } from "zod";
import { canonical } from "../keywords/canonical.ts";
import type { KeywordInventory } from "../keywords/types.ts";
import type { MessagesClient } from "./extract.ts";

export const ADJUDICATE_MODEL = "claude-opus-5";

const schema = z.object({
  credits: z.array(z.object({ required: z.string(), creditedTo: z.string() })),
});

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      credits: {
        type: "array",
        items: {
          type: "object",
          properties: { required: { type: "string" }, creditedTo: { type: "string" } },
          required: ["required", "creditedTo"],
          additionalProperties: false,
        },
      },
    },
    required: ["credits"],
    additionalProperties: false,
  },
};

/**
 * Decides which unmatched requirement terms are covered by an inventory keyword
 * under a different wording (spec D-1b). The model judges only whether two terms
 * denote the same skill; it never computes a score, and every credit it returns
 * is validated against the inventory before being believed.
 */
export async function adjudicateUnmatched(
  client: MessagesClient,
  unmatched: string[],
  inventory: KeywordInventory,
): Promise<Map<string, string>> {
  const credits = new Map<string, string>();
  if (unmatched.length === 0) return credits;

  const prompt = [
    "A candidate's resume claims the skills in INVENTORY.",
    "A job posting requires the terms in UNMATCHED, none of which matched the",
    "inventory by exact wording.",
    "",
    "For each UNMATCHED term, decide whether some INVENTORY keyword denotes the",
    "same skill under different wording. Credit it only if a recruiter reading",
    "the resume would agree the candidate has demonstrated that requirement.",
    "",
    "Credit a broader inventory keyword for a narrower requirement only when the",
    "narrower one is genuinely part of it. Do NOT credit a narrower inventory",
    "keyword for a broader requirement: a posting asking for 'API design' is not",
    "covered by 'Claude API', because the resume claims one specific API and the",
    "posting asks about the discipline.",
    "",
    "Omit any term you cannot confidently credit. Omitting is correct and",
    "expected — a wrong credit tells the candidate her resume covers something it",
    "does not, and she will find out in the interview.",
    "",
    `INVENTORY:\n${inventory.all.join("\n")}`,
    "",
    `UNMATCHED:\n${unmatched.join("\n")}`,
  ].join("\n");

  let parsed: unknown;
  let stopReason: string | null;
  try {
    const response = await client.messages.parse({
      model: ADJUDICATE_MODEL,
      max_tokens: 4096,
      output_config: { effort: "high", format: FORMAT },
      messages: [{ role: "user", content: prompt }],
    });
    parsed = response.parsed_output;
    stopReason = response.stop_reason;
  } catch {
    return credits;
  }

  if (stopReason === "refusal") return credits;
  const validated = schema.safeParse(parsed);
  if (!validated.success) return credits;

  const askedAbout = new Map(unmatched.map((t) => [canonical(t), t]));

  for (const credit of validated.data.credits) {
    // The model may not widen the inventory (D-12) nor answer a question that
    // was not asked. Both are silent-inflation routes; both are dropped here.
    const term = askedAbout.get(canonical(credit.required));
    const keyword = inventory.canonicalIndex.get(canonical(credit.creditedTo));
    if (term === undefined || keyword === undefined) continue;
    credits.set(term, keyword);
  }

  return credits;
}
```

- [ ] **Step 5: Write `applyAdjudication`**

Append to `src/pipeline/coverage.ts`:

```ts
export function applyAdjudication(
  coverage: Coverage,
  credits: Map<string, string>,
): Coverage {
  const stillMissing: string[] = [];
  const matched = [...coverage.matched];

  for (const term of coverage.missing) {
    const creditedTo = credits.get(term);
    if (creditedTo === undefined) stillMissing.push(term);
    else matched.push({ required: term, creditedTo, via: "model" });
  }

  return {
    required: coverage.required,
    matched,
    missing: stillMissing,
    percent:
      coverage.required.length === 0
        ? 0
        : Math.round((matched.length / coverage.required.length) * 100),
  };
}
```

- [ ] **Step 6: Mark inferred credits on the card**

In `src/telegram/format.ts`, change the covered line so an inferred credit is visible:

```ts
const inferred = coverage.matched.filter((m) => m.via === "model").length;
const coveredLine =
  inferred === 0
    ? `Covered ${coverage.matched.length} of ${coverage.required.length} required keywords.`
    : `Covered ${coverage.matched.length} of ${coverage.required.length} required keywords ` +
      `(${inferred} inferred — worded differently in your resume).`;
```

- [ ] **Step 7: Run the tests and the type-checker**

Run: `npm test && npm run typecheck`
Expected: all passing, no type errors.

- [ ] **Step 8: Measure the gain on real data**

Run the same four real requirement sets used to motivate this task and report the before/after percentages, using a stubbed client that returns the credits you would expect a competent model to give. State clearly in your report that this is a stub, not a live model call — it measures the plumbing, not the model's judgement, and the real number is only knowable with an API key.

- [ ] **Step 9: Commit**

```bash
git add src/pipeline/adjudicate.ts src/pipeline/coverage.ts src/pipeline/types.ts src/telegram/format.ts tests
git commit -m "feat: model-adjudicated matching for requirements the index misses"
```

---

### Task 17: `/gaps` proposes resume wording, grounded in real experience

**Files:**
- Create: `src/pipeline/suggest.ts`
- Modify: `src/telegram/format.ts` (add `formatSuggestions`), `src/telegram/bot.ts` (`/gaps` calls it), `src/run.ts` (expose the bullets and language the suggester needs — or pass them from `BotDeps`; choose and say which)
- Test: `tests/pipeline/suggest.test.ts`, extend `tests/telegram/format.test.ts` and `tests/telegram/bot.test.ts`

**Interfaces:**
- Consumes: `Gap` (Task 13), `ExperienceBullet` and `Lang` (Task 2), `MessagesClient` (Task 10).
- Produces:
  - `type Verdict = "covered" | "unclear" | "absent"`
  - `interface Suggestion { keyword: string; verdict: Verdict; wording: string | null; fromBullet: string | null }`
  - `suggestForGaps(client: MessagesClient, gaps: Gap[], bullets: ExperienceBullet[], language: Lang): Promise<Suggestion[]>`
  - `formatSuggestions(suggestions: Suggestion[]): string`

Model: `claude-opus-5`, one batched request, `effort: "high"`, `max_tokens: 32000`. Never set `temperature`, `top_p`, `top_k`, or `thinking`.

Per spec **D-13** every `covered` suggestion must cite an experience bullet, and the citation is validated against the real bullets before the owner sees it — the same discipline as D-4a's locatability filter and the adjudicator's credit validation, applied to text she may paste into a resume. Per **D-14** `absent` is a correct answer and must be reported as one. Per **D-15** nothing is written to any file.

- [ ] **Step 1: Write the failing tests**

`tests/pipeline/suggest.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { suggestForGaps } from "../../src/pipeline/suggest.ts";
import type { ExperienceBullet } from "../../src/profile/types.ts";

const bullets: ExperienceBullet[] = [
  {
    company: "Lada",
    ru: "Вывела распределённую систему массовой загрузки в production, устранив race conditions (Node.js, Kafka, PostgreSQL).",
    en: "Delivered a distributed ingestion pipeline to production by re-architecting it to workflow orchestration (Node.js, Kafka, PostgreSQL).",
  },
  {
    company: "Leroy Merlin",
    ru: "Запустила как tech lead 0-to-1 продукт с end-to-end ownership.",
    en: "Spearheaded a 0-to-1 user-facing product to production as tech lead, owning architecture through launch.",
  },
];

const gaps = [
  { keyword: "API design", postings: 12 },
  { keyword: "Rust", postings: 4 },
];

function client(output: unknown, stopReason = "end_turn") {
  const parse = vi.fn(async (_params: unknown) => ({
    parsed_output: output,
    stop_reason: stopReason,
  }));
  return { client: { messages: { parse } }, parse };
}

describe("suggestForGaps", () => {
  it("returns a covered suggestion with its wording and the bullet it cites", async () => {
    const { client: c } = client({
      suggestions: [
        {
          keyword: "API design",
          verdict: "covered",
          wording: "Designed the ingestion pipeline's service APIs and their contracts.",
          fromBullet: "Delivered a distributed ingestion pipeline to production",
        },
      ],
    });
    const [s] = await suggestForGaps(c as any, [gaps[0]!], bullets, "en");
    expect(s?.verdict).toBe("covered");
    expect(s?.wording).toContain("APIs");
    expect(s?.fromBullet).toContain("distributed ingestion pipeline");
  });

  it("downgrades a covered verdict whose cited bullet does not exist (D-13)", async () => {
    const { client: c } = client({
      suggestions: [
        {
          keyword: "API design",
          verdict: "covered",
          wording: "Led the company's API platform.",
          fromBullet: "Ran a team of forty engineers",
        },
      ],
    });
    const [s] = await suggestForGaps(c as any, [gaps[0]!], bullets, "en");
    expect(s?.verdict).toBe("unclear");
    expect(s?.wording).toBeNull();
  });

  it("downgrades a covered verdict that cites nothing", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "API design", verdict: "covered", wording: "Designed APIs.", fromBullet: null },
      ],
    });
    expect((await suggestForGaps(c as any, [gaps[0]!], bullets, "en"))[0]?.verdict).toBe("unclear");
  });

  it("keeps an absent verdict and offers no wording (D-14)", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "Rust", verdict: "absent", wording: null, fromBullet: null },
      ],
    });
    const [s] = await suggestForGaps(c as any, [gaps[1]!], bullets, "en");
    expect(s?.verdict).toBe("absent");
    expect(s?.wording).toBeNull();
  });

  it("strips wording from an absent verdict even if the model supplied some", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "Rust", verdict: "absent", wording: "Wrote Rust in production.", fromBullet: null },
      ],
    });
    expect((await suggestForGaps(c as any, [gaps[1]!], bullets, "en"))[0]?.wording).toBeNull();
  });

  it("drops a suggestion for a keyword that was not in the gap list", async () => {
    const { client: c } = client({
      suggestions: [
        { keyword: "Kubernetes", verdict: "covered", wording: "x", fromBullet: "Delivered a distributed ingestion pipeline" },
      ],
    });
    expect(await suggestForGaps(c as any, [gaps[0]!], bullets, "en")).toEqual([]);
  });

  it("sends the Russian bullets when the target language is Russian (D-5)", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    await suggestForGaps(c as any, gaps, bullets, "ru");
    const prompt = String((parse.mock.calls[0]![0] as any).messages[0].content);
    expect(prompt).toContain("Вывела распределённую систему");
    expect(prompt).not.toContain("Delivered a distributed ingestion pipeline");
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    await suggestForGaps(c as any, gaps, bullets, "en");
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.top_k).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("makes one batched request for all gaps, not one per gap", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    await suggestForGaps(c as any, gaps, bullets, "en");
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("makes no request and returns nothing when there are no gaps", async () => {
    const { client: c, parse } = client({ suggestions: [] });
    expect(await suggestForGaps(c as any, [], bullets, "en")).toEqual([]);
    expect(parse).not.toHaveBeenCalled();
  });

  it("returns an empty list on refusal rather than inventing suggestions", async () => {
    const { client: c } = client(null, "refusal");
    expect(await suggestForGaps(c as any, gaps, bullets, "en")).toEqual([]);
  });

  it("returns an empty list when the request throws", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    expect(await suggestForGaps({ messages: { parse } } as any, gaps, bullets, "en")).toEqual([]);
  });
});
```

The second, third and fifth tests are the ones that matter. A `covered` verdict the owner acts on becomes a sentence in a document she sends to employers; if its citation is fabricated or absent, the bot has written her a claim she cannot defend. Downgrading to `unclear` is the only safe failure — it returns the judgement to her instead of guessing on her behalf.

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run tests/pipeline/suggest.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the suggester**

`src/pipeline/suggest.ts`:

```ts
import { z } from "zod";
import type { MessagesClient } from "./extract.ts";
import type { Gap } from "./gaps.ts";
import type { ExperienceBullet, Lang } from "../profile/types.ts";

export const SUGGEST_MODEL = "claude-opus-5";

export type Verdict = "covered" | "unclear" | "absent";

export interface Suggestion {
  keyword: string;
  verdict: Verdict;
  /** Proposed resume wording. Always null unless the verdict is "covered". */
  wording: string | null;
  /** A verbatim fragment of the experience bullet the wording draws on. */
  fromBullet: string | null;
}

const schema = z.object({
  suggestions: z.array(
    z.object({
      keyword: z.string(),
      verdict: z.enum(["covered", "unclear", "absent"]),
      wording: z.string().nullable(),
      fromBullet: z.string().nullable(),
    }),
  ),
});

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      suggestions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            keyword: { type: "string" },
            verdict: { type: "string", enum: ["covered", "unclear", "absent"] },
            wording: { type: ["string", "null"] },
            fromBullet: { type: ["string", "null"] },
          },
          required: ["keyword", "verdict", "wording", "fromBullet"],
          additionalProperties: false,
        },
      },
    },
    required: ["suggestions"],
    additionalProperties: false,
  },
};

/** Word-boundary containment, same form as the D-4a locatability filter. */
function spaced(s: string): string {
  return ` ${s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;
}

function buildPrompt(gaps: Gap[], bullets: ExperienceBullet[], language: Lang): string {
  const experience = bullets
    .map((b) => `- [${b.company}] ${language === "ru" ? b.ru : b.en}`)
    .join("\n");

  return [
    "A candidate's resume is missing the keywords in GAPS — job postings asked",
    "for them and her resume does not contain the words.",
    "",
    "For each gap decide, using EXPERIENCE alone:",
    "",
    '- "covered" — her experience clearly shows she has done this; she simply did',
    "  not use the posting's word for it. Give wording she could add to her",
    "  resume, and quote the fragment of the experience bullet it is drawn from.",
    '- "unclear" — the experience neither shows nor rules it out. No wording.',
    '- "absent" — nothing in her experience supports it. No wording.',
    "",
    '"absent" is a correct and expected answer. Do NOT reach for a form of words',
    "when the experience does not support one. She will paste what you write into",
    "a resume and defend it in an interview: a sentence she cannot back is worse",
    "for her than an honest gap, which at least tells her what to go and learn.",
    "",
    "The fragment you quote in fromBullet must appear VERBATIM in one of the",
    "EXPERIENCE lines. A suggestion whose quote cannot be found there is discarded.",
    "",
    `Write the wording in ${language === "ru" ? "Russian" : "English"}.`,
    "",
    `EXPERIENCE:\n${experience}`,
    "",
    `GAPS:\n${gaps.map((g) => `- ${g.keyword} (${g.postings} postings)`).join("\n")}`,
  ].join("\n");
}

export async function suggestForGaps(
  client: MessagesClient,
  gaps: Gap[],
  bullets: ExperienceBullet[],
  language: Lang,
): Promise<Suggestion[]> {
  if (gaps.length === 0) return [];

  let parsed: unknown;
  let stopReason: string | null;
  try {
    const response = await client.messages.parse({
      model: SUGGEST_MODEL,
      max_tokens: 32000,
      output_config: { effort: "high", format: FORMAT },
      messages: [{ role: "user", content: buildPrompt(gaps, bullets, language) }],
    });
    parsed = response.parsed_output;
    stopReason = response.stop_reason;
  } catch {
    return [];
  }

  if (stopReason === "refusal") return [];
  const validated = schema.safeParse(parsed);
  if (!validated.success) return [];

  const asked = new Set(gaps.map((g) => g.keyword.toLowerCase()));
  const haystacks = bullets.map((b) => spaced(language === "ru" ? b.ru : b.en));

  return validated.data.suggestions.flatMap((s): Suggestion[] => {
    // The model may only answer about gaps that were actually asked.
    if (!asked.has(s.keyword.toLowerCase())) return [];

    if (s.verdict === "absent") {
      // Strip any wording the model supplied anyway (D-14).
      return [{ keyword: s.keyword, verdict: "absent", wording: null, fromBullet: null }];
    }

    if (s.verdict === "covered") {
      // D-13: a claim the owner may paste into her resume must cite real
      // experience. An uncited or unlocatable citation is not a weaker
      // suggestion — it is an invented one, so hand the judgement back to her.
      const quote = s.fromBullet;
      const grounded =
        s.wording !== null &&
        quote !== null &&
        quote.trim() !== "" &&
        haystacks.some((h) => h.includes(spaced(quote)));

      if (grounded) {
        return [{ keyword: s.keyword, verdict: "covered", wording: s.wording, fromBullet: quote }];
      }
      return [{ keyword: s.keyword, verdict: "unclear", wording: null, fromBullet: null }];
    }

    return [{ keyword: s.keyword, verdict: "unclear", wording: null, fromBullet: null }];
  });
}
```

- [ ] **Step 4: Render the suggestions**

Add to `src/telegram/format.ts`:

```ts
import type { Suggestion } from "../pipeline/suggest.ts";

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
```

- [ ] **Step 5: Wire `/gaps`**

In `src/telegram/bot.ts`, `/gaps` keeps reporting the counts and then adds suggestions. `BotDeps` needs the bullets, the client, and the language — take them from `runDeps` rather than adding parallel fields, and choose a language from config or default to `"en"`; say in your report which you did and why.

Suggestion generation is on demand (**D-16**): `/gaps` triggers exactly one model call, and only when there are gaps to explain. Guard it the same way `/search` is guarded so two concurrent `/gaps` cannot both fire, and report a failure rather than crashing the handler.

Extend `tests/telegram/bot.test.ts`: `/gaps` before any run says so and makes no model call; after a run it reports counts and suggestions; a suggester failure still reports the counts.

- [ ] **Step 6: Run everything**

Run: `npm test && npm run typecheck`
Expected: all passing, no type errors.

- [ ] **Step 7: Verify the grounding check on the real resume**

Run a probe with a stubbed client that returns one `covered` suggestion citing a genuine fragment of `../about-me.md` and one citing an invented fragment. Confirm the first survives and the second is downgraded to `unclear`. Paste the output into your report — this is the check that stops the bot writing her a claim she cannot defend, and a green suite is not evidence it works on the real file.

- [ ] **Step 8: Commit**

```bash
git add src/pipeline/suggest.ts src/telegram tests
git commit -m "feat: /gaps proposes resume wording grounded in real experience"
```

---

### Task 18: Remember what was scored, so each run advances

**Files:**
- Modify: `src/store/seen.ts` (add a scored record), `src/run.ts` (skip already-scored candidates), `src/telegram/bot.ts` (`/status`, `/reset`), `src/telegram/format.ts` (summary line), `config/profile.yaml` + `src/profile/types.ts` + `src/profile/loadProfile.ts` (add `language`), `src/telegram/bot.ts` (use it)
- Test: extend `tests/store/seen.test.ts`, `tests/run.test.ts`, `tests/telegram/bot.test.ts`, `tests/profile/loadProfile.test.ts`

**Interfaces:**
- Produces:
  - `SeenStore` gains `filterUnscored(jobs: Job[], fingerprint: string): Job[]`, `markScored(jobs: Job[], fingerprint: string): void`, `scoredCount(): number`, and `reset()` clears both tables
  - `RunSummary` gains `alreadyScored: number`
  - `Profile` gains `language: Lang`
  - `inventoryFingerprint(inventory: KeywordInventory): string`

## Why this task exists

At today's coverage nothing clears the 80% band, so nothing is marked sent, so `filterNew` removes nothing, so the deterministic screen returns the same top `maxJudge` postings on every run. The other ~175 survivors are never scored — not this run, not any run — while each run spends roughly 60 model calls re-deriving the same answer.

`seen` cannot be reused for this: spec **D-6** defines it as "sent", `/status` reports it, and `/search all` deliberately ignores it. Scored-but-not-sent is a different fact and needs its own record.

## The part that is not obvious

A scored record must be invalidated when the inventory changes. The owner's whole workflow is: run `/search`, read `/gaps`, add keywords to `config/keywords.yaml`, run again and see coverage rise. If scored records survive an inventory edit, that second run skips every posting it already scored and she sees nothing change — the feature would silently defeat the workflow it exists to support.

So each scored record carries a fingerprint of the inventory it was scored against, and a posting counts as scored only if the fingerprint still matches. Editing `keywords.yaml` therefore re-opens every posting automatically, with no `/reset` to remember.

- [ ] **Step 1: Write the failing store tests**

Add to `tests/store/seen.test.ts`:

```ts
describe("scored records", () => {
  const FP = "fingerprint-v1";

  it("treats everything as unscored before anything is marked", () => {
    const store = openSeenStore(":memory:");
    expect(store.filterUnscored([job("a"), job("b")], FP).map((j) => j.id)).toEqual(["a", "b"]);
    store.close();
  });

  it("skips a posting already scored against the same inventory", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a")], FP);
    expect(store.filterUnscored([job("a"), job("b")], FP).map((j) => j.id)).toEqual(["b"]);
    expect(store.scoredCount()).toBe(1);
    store.close();
  });

  it("re-opens every posting when the inventory fingerprint changes", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a"), job("b")], FP);
    expect(store.filterUnscored([job("a"), job("b")], "fingerprint-v2").map((j) => j.id)).toEqual([
      "a",
      "b",
    ]);
    store.close();
  });

  it("re-opens a posting whose updatedAt changed, like the sent record does", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a", "2026-08-01T00:00:00Z")], FP);
    const edited = job("a", "2026-08-14T00:00:00Z");
    expect(store.filterUnscored([edited], FP).map((j) => j.id)).toEqual(["a"]);
    store.close();
  });

  it("keeps sent and scored independent", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a")], FP);
    expect(store.count()).toBe(0);
    expect(store.scoredCount()).toBe(1);
    store.markSent([job("b")]);
    expect(store.filterUnscored([job("b")], FP).map((j) => j.id)).toEqual(["b"]);
    store.close();
  });

  it("clears both tables on reset", () => {
    const store = openSeenStore(":memory:");
    store.markSent([job("a")]);
    store.markScored([job("a")], FP);
    store.reset();
    expect(store.count()).toBe(0);
    expect(store.scoredCount()).toBe(0);
    store.close();
  });

  it("is idempotent when the same posting is scored twice", () => {
    const store = openSeenStore(":memory:");
    store.markScored([job("a")], FP);
    store.markScored([job("a")], FP);
    expect(store.scoredCount()).toBe(1);
    store.close();
  });
});
```

- [ ] **Step 2: Write the fingerprint and the store changes**

Add to `src/keywords/loadKeywords.ts` (or a sibling — say which you chose):

```ts
import { createHash } from "node:crypto";

/**
 * Identifies the inventory a posting was scored against. When the owner adds
 * keywords, this changes, and every scored record becomes stale — which is the
 * point: her workflow is read /gaps, edit keywords.yaml, run again and watch
 * coverage rise. Records that survived an edit would silently defeat it.
 */
export function inventoryFingerprint(inventory: KeywordInventory): string {
  const material = [...inventory.canonicalIndex.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}
```

Fingerprint the `canonicalIndex`, not the raw file: a comment edit must not invalidate the cache, and an alias change must.

In `src/store/seen.ts` add a second table with the same composite-key discipline as `seen`, plus the fingerprint:

```sql
CREATE TABLE IF NOT EXISTS scored (
  job_id      TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  scored_at   TEXT NOT NULL,
  PRIMARY KEY (job_id, updated_at, fingerprint)
);
```

`filterUnscored` keeps a posting when no row matches all three; `markScored` uses `INSERT OR IGNORE`; `reset()` clears both tables.

- [ ] **Step 3: Wire it into the run**

In `src/run.ts`, after the screen and **before** the `maxJudge` cap, drop postings already scored against the current fingerprint, and report how many that was:

```ts
const screened = screen(fresh, deps.inventory, deps.screenFloor ?? DEFAULT_SCREEN_FLOOR);
const fingerprint = inventoryFingerprint(deps.inventory);
const unscored = deps.store.filterUnscored(screened.map((s) => s.job), fingerprint);
const unscoredIds = new Set(unscored.map((j) => j.id));
const eligible = screened.filter((s) => unscoredIds.has(s.job.id));
const candidates = eligible.slice(0, deps.profile.maxJudge);
```

Mark them scored once each has a coverage result — including the ones that scored below the band, since re-scoring them next run would waste the same calls again. Do **not** mark a posting whose scoring returned `null`: that one is unknown, not done, and must be retried.

Add `alreadyScored: screened.length - eligible.length` to `RunSummary` and surface it in `formatSummary`.

Add to `tests/run.test.ts`:

```ts
it("skips postings already scored against the same inventory", async () => {
  const d = deps() as any;
  const fp = inventoryFingerprint(inventory);
  d.store.markScored([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }], fp);
  const { summary } = await runSearch(d, opts);
  expect(summary.alreadyScored).toBe(1);
  expect(summary.judged).toBe(1);
});

it("marks a below-band posting as scored so the next run moves past it", async () => {
  const d = deps({ scoreFn: async () => coverage(10, ["Rust"]) }) as any;
  await runSearch(d, opts);
  expect(d.store.scoredCount()).toBe(2);
});

it("does NOT mark a posting whose scoring returned null", async () => {
  const d = deps({ scoreFn: async () => null }) as any;
  await runSearch(d, opts);
  expect(d.store.scoredCount()).toBe(0);
});
```

- [ ] **Step 4: Report it in the bot**

`/status` reports both counts. `/reset` clears both and says so. `/search all` ignores the **sent** record as before; it must also ignore the **scored** record, or "show me the current top matches" would return nothing after a first run — that is what `all` means.

- [ ] **Step 5: Add the language field**

`config/profile.yaml`:

```yaml
# Which column of about-me.md the resume-wording suggestions draw on, and the
# language they are written in (spec D-5). "en" or "ru".
language: en
```

Add `language: Lang` to `Profile`, validate it in `loadProfile`'s schema as `z.enum(["en", "ru"])` with a default of `"en"`, and replace `SUGGESTION_LANGUAGE` in `src/telegram/bot.ts` with `deps.runDeps.profile.language`.

This closes a real gap: D-5's Russian path currently exists and is unreachable from the bot, so an owner with a Russian-language target would silently receive English wording. Add a `loadProfile` test pinning both values and the default.

- [ ] **Step 6: Run everything**

Run: `npm test && npm run typecheck`, then the boot check:

```
TELEGRAM_BOT_TOKEN=123:FAKE ANTHROPIC_API_KEY=sk-ant-fake TELEGRAM_ALLOWED_CHAT_ID=1 \
  timeout 25 node --experimental-strip-types src/index.ts
```

Paste the boot output into your report.

- [ ] **Step 7: Demonstrate the advance, on real data**

With a stubbed `scoreFn`, run `runSearch` three times against the full board fixture and report how many postings were scored on each pass and what `alreadyScored` read. Then change the inventory (add one keyword to a copy) and run once more, showing every posting becomes eligible again. This is the behaviour the task exists for; a passing unit test is not the same as watching it advance.

- [ ] **Step 8: Commit**

```bash
git add src config tests
git commit -m "feat: remember scored postings so each run advances down the ranking"
```

---

## Deferred by this plan

Recorded so v1 does not start from a blank page. All are in the spec's "Deferred to v1" section.

- Web UI for per-user credentials, and Vercel deployment (forces webhooks; forces streaming cards).
- Customisation of source links, locations, and the resume through that UI.
- Additional sources — the `JobSource` interface exists, only the Greenhouse adapter is written.
- A `/why <id>` command to re-explain a single verdict. Not in the spec; noted because the judge already produces everything it would need.
