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

### Task 8: The shared cached prompt prefix

**Files:**
- Create: `src/pipeline/promptParts.ts`
- Test: `tests/pipeline/promptParts.test.ts`

**Interfaces:**
- Consumes: `Profile`, `Lang` (Tasks 2–3); `Job` (Task 4).
- Produces:
  - `buildResumePrefix(profile: Profile, language: Lang): string`
  - `buildSystemBlocks(profile: Profile, language: Lang): { type: "text"; text: string; cache_control?: { type: "ephemeral" } }[]`
  - `renderJobForPrompt(job: Job, maxChars: number): string`

This is where **D-5** lives: the prefix carries the Russian bullet column for a Russian posting and the English column for an English one. Because the prefix differs by language it is a separate cache entry per language — correct, and cheap given the board is currently all English.

The prefix must clear **4096 tokens** or the Haiku screen stage never caches (see Global Constraints). Step 5 measures it.

- [ ] **Step 1: Write the failing test**

`tests/pipeline/promptParts.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildResumePrefix, buildSystemBlocks, renderJobForPrompt } from "../../src/pipeline/promptParts.ts";
import type { Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

const profile: Profile = {
  bullets: [
    { company: "Lada", ru: "Вывела систему в production.", en: "Delivered a pipeline to production." },
    { company: "Leroy", ru: "Запустила 0-to-1 продукт.", en: "Spearheaded a 0-to-1 product." },
  ],
  target: "Senior/Staff full-stack with AI",
  stopWords: [],
  excludedDepartments: [],
  proficiency: { typescript: "expert", python: "basic", rust: "none" },
  thresholds: { strong: 75, watch: 65 },
  topN: 10,
  maxJudge: 30,
};

describe("buildResumePrefix", () => {
  it("uses the English bullets for an English posting (D-5)", () => {
    const prefix = buildResumePrefix(profile, "en");
    expect(prefix).toContain("Delivered a pipeline to production.");
    expect(prefix).not.toContain("Вывела систему в production.");
  });

  it("uses the Russian bullets for a Russian posting (D-5)", () => {
    const prefix = buildResumePrefix(profile, "ru");
    expect(prefix).toContain("Вывела систему в production.");
    expect(prefix).not.toContain("Delivered a pipeline to production.");
  });

  it("includes every proficiency entry so the stack score can use it (D-7)", () => {
    const prefix = buildResumePrefix(profile, "en");
    expect(prefix).toContain("typescript: expert");
    expect(prefix).toContain("python: basic");
    expect(prefix).toContain("rust: none");
  });

  it("includes the target role", () => {
    expect(buildResumePrefix(profile, "en")).toContain("Senior/Staff full-stack with AI");
  });
});

describe("buildSystemBlocks", () => {
  it("marks the last block for caching so the prefix is reused across postings", () => {
    const blocks = buildSystemBlocks(profile, "en");
    expect(blocks.at(-1)?.cache_control).toEqual({ type: "ephemeral" });
  });
});

describe("renderJobForPrompt", () => {
  const job: Job = {
    id: "s:1",
    sourceId: "s",
    title: "Staff Software Engineer",
    company: "Anthropic",
    location: "Remote-Friendly | San Francisco, CA",
    locationTags: ["remote", "usa"],
    url: "https://example.com/1",
    text: "x".repeat(500),
    language: "en",
    departments: ["Engineering"],
    updatedAt: "2026-08-01T00:00:00Z",
  };

  it("includes id, title, location and department so the model can cite them", () => {
    const rendered = renderJobForPrompt(job, 1000);
    expect(rendered).toContain("s:1");
    expect(rendered).toContain("Staff Software Engineer");
    expect(rendered).toContain("Remote-Friendly | San Francisco, CA");
    expect(rendered).toContain("Engineering");
  });

  it("marks a shortened description explicitly rather than silently cutting it", () => {
    const rendered = renderJobForPrompt(job, 100);
    expect(rendered).toContain("[description shortened");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/pipeline/promptParts.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the module**

`src/pipeline/promptParts.ts`:

```ts
import type { Lang, Profile } from "../profile/types.ts";
import type { Job } from "./types.ts";

export interface SystemBlock {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral" };
}

const RUBRIC = `Scoring rubric — total 100 points:
- Stack (0-30): overlap between what the posting demands and the proficiency map
  below. Weight each demanded skill by the distance from the declared level:
  expert = full credit, strong = near full, working = partial, basic = small,
  none = zero. A demanded skill the candidate lacks LOWERS this score; it never
  disqualifies the posting.
- Domain (0-25): AI tooling, agents, evals, RAG, developer tools, reliability,
  distributed data pipelines.
- Seniority (0-20): how the demanded years and level line up with Senior/Staff.
- Role type (0-15): individual-contributor full-stack scores high. People
  management, SRE/on-call-centric roles, and travel-heavy customer-facing roles
  score low. Do not exclude them — score them.
- Location (0-10): remote scores highest, then US relocation, then Europe onsite.`;

export function buildResumePrefix(profile: Profile, language: Lang): string {
  const bullets = profile.bullets
    .map((b) => `- [${b.company}] ${language === "ru" ? b.ru : b.en}`)
    .join("\n");

  const proficiency = Object.entries(profile.proficiency)
    .map(([skill, level]) => `- ${skill}: ${level}`)
    .join("\n");

  return [
    "You are screening job postings for one specific candidate.",
    "",
    "TARGET ROLE",
    profile.target,
    "",
    "CANDIDATE EXPERIENCE",
    bullets,
    "",
    "PROFICIENCY MAP (expert > strong > working > basic > none)",
    proficiency,
    "",
    RUBRIC,
  ].join("\n");
}

export function buildSystemBlocks(profile: Profile, language: Lang): SystemBlock[] {
  return [
    {
      type: "text",
      text: buildResumePrefix(profile, language),
      cache_control: { type: "ephemeral" },
    },
  ];
}

export function renderJobForPrompt(job: Job, maxChars: number): string {
  const body =
    job.text.length <= maxChars
      ? job.text
      : `${job.text.slice(0, maxChars)}\n[description shortened from ${job.text.length} to ${maxChars} characters]`;

  return [
    `ID: ${job.id}`,
    `TITLE: ${job.title}`,
    `COMPANY: ${job.company}`,
    `LOCATION: ${job.location}`,
    `DEPARTMENTS: ${job.departments.join(", ") || "(none)"}`,
    "DESCRIPTION:",
    body,
  ].join("\n");
}
```

The prefix is built from `profile` alone and never interpolates a timestamp, a job id, or a counter — that is what keeps the cache prefix byte-identical across postings.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/pipeline/promptParts.test.ts`
Expected: 7 passing.

- [ ] **Step 5: Measure the prefix against the Haiku cache minimum**

Run:

```bash
node --experimental-strip-types -e '
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { loadProfile } from "./src/profile/loadProfile.ts";
import { buildResumePrefix } from "./src/pipeline/promptParts.ts";
const profile = loadProfile(
  readFileSync("../about-me.md", "utf8"),
  readFileSync("config/profile.yaml", "utf8"),
);
const client = new Anthropic();
for (const model of ["claude-haiku-4-5", "claude-opus-5"]) {
  const r = await client.messages.countTokens({
    model,
    messages: [{ role: "user", content: buildResumePrefix(profile, "en") }],
  });
  console.log(model, r.input_tokens);
}
'
```

Expected: `claude-haiku-4-5` above **4096**, `claude-opus-5` above **512**. If the Haiku count is under 4096, the screen stage will silently never cache — say so in the task report and stop rather than padding the prompt with filler to game the threshold.

- [ ] **Step 6: Commit**

```bash
git add src/pipeline/promptParts.ts tests/pipeline/promptParts.test.ts
git commit -m "feat: build the cached, language-aware resume prompt prefix"
```

---

### Task 9: The screen stage

**Files:**
- Create: `src/pipeline/screen.ts`
- Test: `tests/pipeline/screen.test.ts`

**Interfaces:**
- Consumes: `Job` (Task 4), `Profile` (Task 3), `buildSystemBlocks` / `renderJobForPrompt` (Task 8).
- Produces:
  - `interface ScreenResult { job: Job; coarseScore: number }`
  - `screen(client: MessagesClient, jobs: Job[], profile: Profile, opts?: { batchSize?: number; cutoff?: number }): Promise<ScreenResult[]>`
  - `type MessagesClient = { messages: { parse(params: unknown): Promise<{ parsed_output: unknown; stop_reason: string | null }> } }`

Model: `claude-haiku-4-5`, batches of 25 postings, `effort: "low"`, `max_tokens: 4096`. Returns everything at or above `cutoff` (default 40), sorted descending. Haiku 4.5 predates the parameter removals, but do not set `temperature` anyway — the pipeline stays uniform.

- [ ] **Step 1: Write the failing test**

`tests/pipeline/screen.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { screen } from "../../src/pipeline/screen.ts";
import type { Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

const profile: Profile = {
  bullets: [{ company: "Lada", ru: "RU-BULLET", en: "EN-BULLET" }],
  target: "Senior/Staff full-stack with AI",
  stopWords: [],
  excludedDepartments: [],
  proficiency: { typescript: "expert" },
  thresholds: { strong: 75, watch: 65 },
  topN: 10,
  maxJudge: 30,
};

function job(id: string, language: "en" | "ru" = "en"): Job {
  return {
    id,
    sourceId: "s",
    title: `Role ${id}`,
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text: "Build backend systems.",
    language,
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  };
}

function clientReturning(scores: Record<string, number>) {
  const parse = vi.fn(async (params: any) => ({
    stop_reason: "end_turn",
    parsed_output: {
      scores: params.messages[0].content
        .match(/ID: (\S+)/g)
        .map((m: string) => m.slice(4))
        .map((id: string) => ({ id, score: scores[id] ?? 0 })),
    },
  }));
  return { client: { messages: { parse } }, parse };
}

describe("screen", () => {
  it("keeps postings at or above the cutoff and drops the rest", async () => {
    const { client } = clientReturning({ "s:1": 80, "s:2": 10, "s:3": 55 });
    const result = await screen(client as any, [job("s:1"), job("s:2"), job("s:3")], profile, {
      cutoff: 40,
    });
    expect(result.map((r) => r.job.id)).toEqual(["s:1", "s:3"]);
  });

  it("sorts by coarse score, highest first", async () => {
    const { client } = clientReturning({ "s:1": 50, "s:2": 90 });
    const result = await screen(client as any, [job("s:1"), job("s:2")], profile, { cutoff: 0 });
    expect(result.map((r) => r.coarseScore)).toEqual([90, 50]);
  });

  it("batches rather than sending one request per posting", async () => {
    const { client, parse } = clientReturning({});
    const jobs = Array.from({ length: 60 }, (_, i) => job(`s:${i}`));
    await screen(client as any, jobs, profile, { batchSize: 25, cutoff: 0 });
    expect(parse).toHaveBeenCalledTimes(3);
  });

  it("groups by posting language so each batch gets the right resume column (D-5)", async () => {
    const { client, parse } = clientReturning({});
    await screen(client as any, [job("s:1", "en"), job("s:2", "ru")], profile, { cutoff: 0 });
    const prefixes = parse.mock.calls.map((c: any[]) => c[0].system[0].text);
    expect(prefixes.some((p: string) => p.includes("EN-BULLET"))).toBe(true);
    expect(prefixes.some((p: string) => p.includes("RU-BULLET"))).toBe(true);
  });

  it("uses the cheap model and marks the prefix cacheable", async () => {
    const { client, parse } = clientReturning({});
    await screen(client as any, [job("s:1")], profile, { cutoff: 0 });
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-haiku-4-5");
    expect(params.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(params.temperature).toBeUndefined();
  });

  it("drops a batch whose response is unusable instead of aborting the run", async () => {
    const parse = vi.fn(async () => ({ stop_reason: "refusal", parsed_output: null }));
    const result = await screen({ messages: { parse } } as any, [job("s:1")], profile, {
      cutoff: 0,
    });
    expect(result).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/pipeline/screen.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the screen stage**

`src/pipeline/screen.ts`:

```ts
import { z } from "zod";
import type { Lang, Profile } from "../profile/types.ts";
import { buildSystemBlocks, renderJobForPrompt } from "./promptParts.ts";
import type { Job } from "./types.ts";

export const SCREEN_MODEL = "claude-haiku-4-5";
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CUTOFF = 40;
const JOB_CHARS_FOR_SCREEN = 1200;

export interface ScreenResult {
  job: Job;
  coarseScore: number;
}

export interface MessagesClient {
  messages: {
    parse(params: unknown): Promise<{ parsed_output: unknown; stop_reason: string | null }>;
  };
}

const screenSchema = z.object({
  scores: z.array(z.object({ id: z.string(), score: z.number().min(0).max(100) })),
});

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export async function screen(
  client: MessagesClient,
  jobs: Job[],
  profile: Profile,
  opts: { batchSize?: number; cutoff?: number } = {},
): Promise<ScreenResult[]> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
  const cutoff = opts.cutoff ?? DEFAULT_CUTOFF;

  const byLanguage = new Map<Lang, Job[]>();
  for (const job of jobs) {
    const bucket = byLanguage.get(job.language) ?? [];
    bucket.push(job);
    byLanguage.set(job.language, bucket);
  }

  const results: ScreenResult[] = [];

  for (const [language, languageJobs] of byLanguage) {
    const system = buildSystemBlocks(profile, language);

    for (const batch of chunk(languageJobs, batchSize)) {
      const byId = new Map(batch.map((j) => [j.id, j]));
      const prompt = [
        "Give each posting below a rough 0-100 fit score using the rubric.",
        "This is a fast triage pass — do not explain, just score.",
        "Return one entry per posting, using the exact ID given.",
        "",
        batch.map((j) => renderJobForPrompt(j, JOB_CHARS_FOR_SCREEN)).join("\n\n---\n\n"),
      ].join("\n");

      let parsed: unknown;
      let stopReason: string | null;
      try {
        const response = await client.messages.parse({
          model: SCREEN_MODEL,
          max_tokens: 4096,
          output_config: { effort: "low", format: toJsonSchema() },
          system,
          messages: [{ role: "user", content: prompt }],
        });
        parsed = response.parsed_output;
        stopReason = response.stop_reason;
      } catch {
        continue; // a failed batch costs coverage, not the run — reported in the summary
      }

      if (stopReason === "refusal") continue;
      const validated = screenSchema.safeParse(parsed);
      if (!validated.success) continue;

      for (const entry of validated.data.scores) {
        const job = byId.get(entry.id);
        if (job && entry.score >= cutoff) {
          results.push({ job, coarseScore: entry.score });
        }
      }
    }
  }

  return results.sort((a, b) => b.coarseScore - a.coarseScore);
}

function toJsonSchema() {
  return {
    type: "json_schema" as const,
    schema: {
      type: "object",
      properties: {
        scores: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              score: { type: "integer" },
            },
            required: ["id", "score"],
            additionalProperties: false,
          },
        },
      },
      required: ["scores"],
      additionalProperties: false,
    },
  };
}
```

`output_config.format` is used rather than a tool, because the screen stage needs data, not an action. The raw JSON schema is written by hand instead of via `zodOutputFormat` so the structure the API sees is explicit in this file.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/pipeline/screen.test.ts`
Expected: 6 passing.

- [ ] **Step 5: Commit**

```bash
git add src/pipeline/screen.ts tests/pipeline/screen.test.ts
git commit -m "feat: coarse-screen postings with the cheap model"
```

---

### Task 10: The judge stage

**Files:**
- Create: `src/pipeline/judge.ts`
- Test: `tests/pipeline/judge.test.ts`

**Interfaces:**
- Consumes: `ScreenResult`, `MessagesClient` (Task 9); `Verdict` (Task 4); `Profile` (Task 3); prompt parts (Task 8).
- Produces:
  - `judge(client: MessagesClient, candidates: ScreenResult[], profile: Profile, opts?: { concurrency?: number; onProgress?: (done: number, total: number) => void }): Promise<{ scored: { job: Job; verdict: Verdict }[]; unscored: number }>`

Model: `claude-opus-5`, one request per posting, `effort: "high"`, `max_tokens: 8192` (thinking is on by default and shares that budget). Bounded concurrency of 4. Per **D-4**, a verdict without quotes is retried once and then dropped.

- [ ] **Step 1: Write the failing test**

`tests/pipeline/judge.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { judge } from "../../src/pipeline/judge.ts";
import type { Job } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

const profile: Profile = {
  bullets: [{ company: "Lada", ru: "RU-BULLET", en: "EN-BULLET" }],
  target: "Senior/Staff full-stack with AI",
  stopWords: [],
  excludedDepartments: [],
  proficiency: { typescript: "expert", python: "basic" },
  thresholds: { strong: 75, watch: 65 },
  topN: 10,
  maxJudge: 30,
};

function job(id: string, language: "en" | "ru" = "en"): Job {
  return {
    id,
    sourceId: "s",
    title: `Role ${id}`,
    company: "Anthropic",
    location: "San Francisco, CA",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text: "Build backend systems.",
    language,
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  };
}

const goodVerdict = {
  score: 82,
  breakdown: { stack: 26, domain: 22, seniority: 17, roleType: 12, location: 5 },
  quotes: ["8+ years as a Fullstack engineer", "shipped LLM-native features"],
  matchedBullets: ["Delivered a pipeline to production"],
  missing: "no HR-domain experience",
};

function clientReturning(...outputs: unknown[]) {
  const parse = vi.fn();
  for (const out of outputs) {
    parse.mockResolvedValueOnce({ stop_reason: "end_turn", parsed_output: out });
  }
  parse.mockResolvedValue({ stop_reason: "end_turn", parsed_output: goodVerdict });
  return { client: { messages: { parse } }, parse };
}

describe("judge", () => {
  it("returns a verdict per candidate", async () => {
    const { client } = clientReturning(goodVerdict, goodVerdict);
    const result = await judge(
      client as any,
      [{ job: job("s:1"), coarseScore: 80 }, { job: job("s:2"), coarseScore: 70 }],
      profile,
    );
    expect(result.scored).toHaveLength(2);
    expect(result.scored[0]?.verdict.score).toBe(82);
    expect(result.unscored).toBe(0);
  });

  it("retries once when the verdict carries no quotes, then accepts the retry (D-4)", async () => {
    const { client, parse } = clientReturning({ ...goodVerdict, quotes: [] }, goodVerdict);
    const result = await judge(client as any, [{ job: job("s:1"), coarseScore: 80 }], profile);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(result.scored).toHaveLength(1);
  });

  it("drops the posting and counts it as unscored when both attempts lack quotes (D-4)", async () => {
    const noQuotes = { ...goodVerdict, quotes: [] };
    const parse = vi.fn().mockResolvedValue({ stop_reason: "end_turn", parsed_output: noQuotes });
    const result = await judge(
      { messages: { parse } } as any,
      [{ job: job("s:1"), coarseScore: 80 }],
      profile,
    );
    expect(result.scored).toHaveLength(0);
    expect(result.unscored).toBe(1);
  });

  it("counts a posting as unscored when the request keeps failing", async () => {
    const parse = vi.fn().mockRejectedValue(new Error("network down"));
    const result = await judge(
      { messages: { parse } } as any,
      [{ job: job("s:1"), coarseScore: 80 }],
      profile,
    );
    expect(result.scored).toHaveLength(0);
    expect(result.unscored).toBe(1);
  });

  it("uses the strong model and sets no forbidden parameters", async () => {
    const { client, parse } = clientReturning(goodVerdict);
    await judge(client as any, [{ job: job("s:1"), coarseScore: 80 }], profile);
    const params = parse.mock.calls[0]![0] as any;
    expect(params.model).toBe("claude-opus-5");
    expect(params.temperature).toBeUndefined();
    expect(params.top_p).toBeUndefined();
    expect(params.thinking).toBeUndefined();
    expect(params.output_config.effort).toBe("high");
  });

  it("sends the Russian resume column for a Russian posting (D-5)", async () => {
    const { client, parse } = clientReturning(goodVerdict);
    await judge(client as any, [{ job: job("s:1", "ru"), coarseScore: 80 }], profile);
    expect((parse.mock.calls[0]![0] as any).system[0].text).toContain("RU-BULLET");
  });

  it("reports progress as verdicts land", async () => {
    const { client } = clientReturning(goodVerdict, goodVerdict);
    const seen: number[] = [];
    await judge(
      client as any,
      [{ job: job("s:1"), coarseScore: 80 }, { job: job("s:2"), coarseScore: 70 }],
      profile,
      { onProgress: (done) => seen.push(done) },
    );
    expect(seen).toEqual([1, 2]);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/pipeline/judge.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the judge stage**

`src/pipeline/judge.ts`:

```ts
import { z } from "zod";
import type { Profile } from "../profile/types.ts";
import { buildSystemBlocks, renderJobForPrompt } from "./promptParts.ts";
import type { MessagesClient, ScreenResult } from "./screen.ts";
import type { Job, Verdict } from "./types.ts";

export const JUDGE_MODEL = "claude-opus-5";
const DEFAULT_CONCURRENCY = 4;
const JOB_CHARS_FOR_JUDGE = 6000;

const verdictSchema = z.object({
  score: z.number().int().min(0).max(100),
  breakdown: z.object({
    stack: z.number().int().min(0).max(30),
    domain: z.number().int().min(0).max(25),
    seniority: z.number().int().min(0).max(20),
    roleType: z.number().int().min(0).max(15),
    location: z.number().int().min(0).max(10),
  }),
  quotes: z.array(z.string()),
  matchedBullets: z.array(z.string()),
  missing: z.string(),
});

const JUDGE_FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      score: { type: "integer" },
      breakdown: {
        type: "object",
        properties: {
          stack: { type: "integer" },
          domain: { type: "integer" },
          seniority: { type: "integer" },
          roleType: { type: "integer" },
          location: { type: "integer" },
        },
        required: ["stack", "domain", "seniority", "roleType", "location"],
        additionalProperties: false,
      },
      quotes: { type: "array", items: { type: "string" } },
      matchedBullets: { type: "array", items: { type: "string" } },
      missing: { type: "string" },
    },
    required: ["score", "breakdown", "quotes", "matchedBullets", "missing"],
    additionalProperties: false,
  },
};

export interface JudgeOutcome {
  scored: { job: Job; verdict: Verdict }[];
  unscored: number;
}

function buildPrompt(job: Job, insist: boolean): string {
  return [
    "Score this posting against the rubric.",
    "",
    "Return: the total score, the per-criterion breakdown, 2-3 VERBATIM quotes",
    "from the posting, 2-3 candidate experience bullets they match, and what the",
    "candidate is missing.",
    insist
      ? "Your previous answer contained no quotes. Quotes are mandatory: copy them word for word from the DESCRIPTION below."
      : "Quotes must be copied word for word from the DESCRIPTION below.",
    "",
    renderJobForPrompt(job, JOB_CHARS_FOR_JUDGE),
  ].join("\n");
}

async function judgeOne(
  client: MessagesClient,
  job: Job,
  profile: Profile,
): Promise<Verdict | null> {
  const system = buildSystemBlocks(profile, job.language);

  for (const insist of [false, true]) {
    let parsed: unknown;
    let stopReason: string | null;
    try {
      const response = await client.messages.parse({
        model: JUDGE_MODEL,
        max_tokens: 8192,
        output_config: { effort: "high", format: JUDGE_FORMAT },
        system,
        messages: [{ role: "user", content: buildPrompt(job, insist) }],
      });
      parsed = response.parsed_output;
      stopReason = response.stop_reason;
    } catch {
      continue;
    }

    if (stopReason === "refusal") continue;
    const validated = verdictSchema.safeParse(parsed);
    if (!validated.success) continue;
    // D-4: a verdict with no citations is a number the model invented.
    if (validated.data.quotes.length === 0) continue;
    return validated.data;
  }

  return null;
}

export async function judge(
  client: MessagesClient,
  candidates: ScreenResult[],
  profile: Profile,
  opts: { concurrency?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<JudgeOutcome> {
  const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY;
  const scored: { job: Job; verdict: Verdict }[] = [];
  let unscored = 0;
  let done = 0;
  let next = 0;

  async function worker(): Promise<void> {
    while (next < candidates.length) {
      const candidate = candidates[next++]!;
      const verdict = await judgeOne(client, candidate.job, profile);
      if (verdict) scored.push({ job: candidate.job, verdict });
      else unscored += 1;
      done += 1;
      opts.onProgress?.(done, candidates.length);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, candidates.length) }, worker),
  );

  return { scored, unscored };
}
```

The SDK already retries 429 and 5xx with backoff (`maxRetries` defaults to 2), so this loop adds only the D-4 citation retry rather than a second transport-level retry stack.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/pipeline/judge.test.ts`
Expected: 7 passing.

- [ ] **Step 5: Commit**

```bash
git add src/pipeline/judge.ts tests/pipeline/judge.test.ts
git commit -m "feat: score postings against the rubric with citation enforcement"
```

---

### Task 11: Ranking and tiering

**Files:**
- Create: `src/pipeline/rank.ts`
- Test: `tests/pipeline/rank.test.ts`

**Interfaces:**
- Consumes: `Verdict`, `Job`, `ScoredJob`, `Tier` (Task 4); `Profile` (Task 3).
- Produces:
  - `rank(scored: { job: Job; verdict: Verdict }[], profile: Profile): { sent: ScoredJob[]; belowCount: number }`

Per **D-2**: `>= strong` is `strong`, `>= watch` is `watch`, below that is counted but not sent; `sent` is capped at `topN`.

- [ ] **Step 1: Write the failing test**

`tests/pipeline/rank.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { rank } from "../../src/pipeline/rank.ts";
import type { Job, Verdict } from "../../src/pipeline/types.ts";
import type { Profile } from "../../src/profile/types.ts";

const profile: Profile = {
  bullets: [],
  target: "t",
  stopWords: [],
  excludedDepartments: [],
  proficiency: {},
  thresholds: { strong: 75, watch: 65 },
  topN: 3,
  maxJudge: 30,
};

function entry(id: string, score: number) {
  const job = {
    id,
    sourceId: "s",
    title: id,
    company: "Anthropic",
    location: "SF",
    locationTags: ["usa"],
    url: `https://example.com/${id}`,
    text: "t",
    language: "en",
    departments: [],
    updatedAt: "2026-08-01T00:00:00Z",
  } as Job;
  const verdict = {
    score,
    breakdown: { stack: 0, domain: 0, seniority: 0, roleType: 0, location: 0 },
    quotes: ["q"],
    matchedBullets: ["m"],
    missing: "",
  } as Verdict;
  return { job, verdict };
}

describe("rank", () => {
  it("assigns tiers at the configured thresholds", () => {
    const { sent } = rank([entry("a", 82), entry("b", 70), entry("c", 64)], profile);
    expect(sent.map((s) => [s.job.id, s.tier])).toEqual([
      ["a", "strong"],
      ["b", "watch"],
    ]);
  });

  it("treats a score exactly on a threshold as belonging to that tier", () => {
    const { sent } = rank([entry("a", 75), entry("b", 65)], profile);
    expect(sent.map((s) => s.tier)).toEqual(["strong", "watch"]);
  });

  it("counts below-tier postings without sending them", () => {
    const { sent, belowCount } = rank([entry("a", 82), entry("b", 20), entry("c", 10)], profile);
    expect(sent).toHaveLength(1);
    expect(belowCount).toBe(2);
  });

  it("sorts by score descending", () => {
    const { sent } = rank([entry("a", 70), entry("b", 90), entry("c", 80)], profile);
    expect(sent.map((s) => s.job.id)).toEqual(["b", "c", "a"]);
  });

  it("caps the sent list at topN", () => {
    const { sent } = rank(
      [entry("a", 95), entry("b", 90), entry("c", 85), entry("d", 80)],
      profile,
    );
    expect(sent).toHaveLength(3);
  });

  it("returns an empty list without throwing when nothing was scored", () => {
    expect(rank([], profile)).toEqual({ sent: [], belowCount: 0 });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/pipeline/rank.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the ranker**

`src/pipeline/rank.ts`:

```ts
import type { Profile } from "../profile/types.ts";
import type { Job, ScoredJob, Tier, Verdict } from "./types.ts";

export interface RankResult {
  sent: ScoredJob[];
  belowCount: number;
}

export function rank(
  scored: { job: Job; verdict: Verdict }[],
  profile: Profile,
): RankResult {
  const { strong, watch } = profile.thresholds;

  const tiered: ScoredJob[] = scored.map(({ job, verdict }) => ({
    job,
    verdict,
    tier: (verdict.score >= strong ? "strong" : verdict.score >= watch ? "watch" : "below") as Tier,
  }));

  const sendable = tiered
    .filter((s) => s.tier !== "below")
    .sort((a, b) => b.verdict.score - a.verdict.score);

  return {
    sent: sendable.slice(0, profile.topN),
    belowCount: tiered.filter((s) => s.tier === "below").length,
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/pipeline/rank.test.ts`
Expected: 6 passing.

- [ ] **Step 5: Commit**

```bash
git add src/pipeline/rank.ts tests/pipeline/rank.test.ts
git commit -m "feat: rank scored postings into tiers"
```

---

### Task 12: Card and summary rendering

**Files:**
- Create: `src/telegram/format.ts`
- Test: `tests/telegram/format.test.ts`

**Interfaces:**
- Consumes: `ScoredJob`, `LocationTag`, `RunSummary` (Task 4).
- Produces:
  - `formatCard(scored: ScoredJob): string`
  - `formatSummary(summary: RunSummary, sentCount: number): string`
  - `formatLocationTags(tags: LocationTag[]): string`

Plain text, no Markdown parse mode — job titles contain `+`, `|`, `(`, `-` and would otherwise need escaping for every Telegram formatting dialect.

- [ ] **Step 1: Write the failing test**

`tests/telegram/format.test.ts`:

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
    departments: ["Engineering & Design - Product"],
    updatedAt: "2026-08-01T00:00:00Z",
  },
  verdict: {
    score: 82,
    breakdown: { stack: 26, domain: 22, seniority: 17, roleType: 12, location: 5 },
    quotes: ["8+ years as a Fullstack or product engineer"],
    matchedBullets: ["Senior Fullstack and tech lead on a 0-to-1 product"],
    missing: "no HR/people-domain experience",
  },
  tier: "strong",
};

describe("formatCard", () => {
  it("leads with the tier marker, score and title", () => {
    expect(formatCard(scored).split("\n")[0]).toBe(
      "🟢 82 · Staff Software Engineer, People Products",
    );
  });

  it("shows the full per-criterion breakdown", () => {
    expect(formatCard(scored)).toContain(
      "Stack 26/30 · Domain 22/25 · Seniority 17/20 · Role 12/15 · Location 5/10",
    );
  });

  it("includes the quotes, the matched bullets, the gap and the link", () => {
    const card = formatCard(scored);
    expect(card).toContain("8+ years as a Fullstack or product engineer");
    expect(card).toContain("Senior Fullstack and tech lead on a 0-to-1 product");
    expect(card).toContain("no HR/people-domain experience");
    expect(card).toContain("https://job-boards.greenhouse.io/anthropic/jobs/1");
  });

  it("uses the yellow marker for the watch tier", () => {
    const watch = { ...scored, tier: "watch" as const, verdict: { ...scored.verdict, score: 70 } };
    expect(formatCard(watch).startsWith("🟡 70 ")).toBe(true);
  });

  it("omits the missing line when there is no gap to report", () => {
    const noGap = { ...scored, verdict: { ...scored.verdict, missing: "" } };
    expect(formatCard(noGap)).not.toContain("Missing:");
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
    expect(text).toContain("249");
    expect(text).toContain("already sent: 12");
    expect(text).toContain("below the bar: 18");
    expect(text).toContain("not scored: 2");
    expect(text).toContain("sent: 10");
  });

  it("names a failed source instead of hiding it", () => {
    const text = formatSummary({ ...summary, sourceErrors: ["anthropic: 503"] }, 0);
    expect(text).toContain("anthropic: 503");
  });

  it("says plainly when nothing cleared the bar", () => {
    expect(formatSummary({ ...summary, below: 30 }, 0)).toContain("Nothing cleared the bar");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/telegram/format.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the formatter**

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
  const { job, verdict, tier } = scored;
  const marker = tier === "strong" ? "🟢" : "🟡";
  const b = verdict.breakdown;

  const lines = [
    `${marker} ${verdict.score} · ${job.title}`,
    `${job.company} · ${formatLocationTags(job.locationTags)}: ${job.location}`,
    "",
    `Stack ${b.stack}/30 · Domain ${b.domain}/25 · Seniority ${b.seniority}/20 · ` +
      `Role ${b.roleType}/15 · Location ${b.location}/10`,
    "",
    "Matched:",
    ...verdict.quotes.map((q, i) => {
      const bullet = verdict.matchedBullets[i];
      return bullet ? `• "${q}"\n  ↔ ${bullet}` : `• "${q}"`;
    }),
  ];

  if (verdict.missing.trim() !== "") {
    lines.push("", `Missing: ${verdict.missing}`);
  }
  lines.push("", job.url);

  return lines.join("\n");
}

export function formatSummary(summary: RunSummary, sentCount: number): string {
  const lines = [
    `Fetched ${summary.fetched} · after filters ${summary.filtered} · ` +
      `already sent: ${summary.alreadySent}`,
    `Screened to ${summary.screened} · judged ${summary.judged} · ` +
      `below the bar: ${summary.below} · not scored: ${summary.unscored}`,
    `sent: ${sentCount}`,
  ];
  if (sentCount === 0) {
    lines.push("Nothing cleared the bar this run.");
  }
  if (summary.sourceErrors.length > 0) {
    lines.push(`Source failures: ${summary.sourceErrors.join("; ")}`);
  }
  return lines.join("\n");
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/telegram/format.test.ts`
Expected: all passing.

- [ ] **Step 5: Commit**

```bash
git add src/telegram/format.ts tests/telegram/format.test.ts
git commit -m "feat: render job cards and the run summary"
```

---

### Task 13: The run orchestration

**Files:**
- Create: `src/run.ts`
- Test: `tests/run.test.ts`

**Interfaces:**
- Consumes: every pipeline module and the seen store.
- Produces:
  - `interface RunDeps { sources: JobSource[]; profile: Profile; store: SeenStore; client: MessagesClient; screenFn?: typeof screen; judgeFn?: typeof judge }`
  - `interface RunOptions { includeSeen: boolean; onStage: (label: string) => void }`
  - `runSearch(deps: RunDeps, opts: RunOptions): Promise<{ sent: ScoredJob[]; summary: RunSummary }>`

This is the whole `/search` flow with Telegram removed, which is what makes it testable. `runSearch` does **not** mark postings as sent — the caller does that after delivery succeeds, so a Telegram failure does not silently swallow a match.

- [ ] **Step 1: Write the failing test**

`tests/run.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../src/run.ts";
import { openSeenStore } from "../src/store/seen.ts";
import type { Profile } from "../src/profile/types.ts";
import type { RawJob } from "../src/sources/types.ts";

const profile: Profile = {
  bullets: [{ company: "Lada", ru: "RU", en: "EN" }],
  target: "Senior/Staff full-stack with AI",
  stopWords: [],
  excludedDepartments: ["Finance"],
  proficiency: { typescript: "expert" },
  thresholds: { strong: 75, watch: 65 },
  topN: 10,
  maxJudge: 30,
};

function raw(id: string, over: Partial<RawJob> = {}): RawJob {
  return {
    id,
    title: `Role ${id}`,
    location: "San Francisco, CA",
    url: `https://example.com/${id}`,
    contentHtml: "<p>Build backend systems.</p>",
    departments: ["Engineering"],
    updatedAt: "2026-08-01T00:00:00Z",
    ...over,
  };
}

function sourceOf(jobs: RawJob[]) {
  return { id: "s", company: "Anthropic", fetch: async () => jobs };
}

const deps = (over: Record<string, unknown> = {}) => ({
  sources: [sourceOf([raw("1"), raw("2")])],
  profile,
  store: openSeenStore(":memory:"),
  client: { messages: { parse: vi.fn() } } as any,
  screenFn: async (_c: any, jobs: any[]) =>
    jobs.map((job, i) => ({ job, coarseScore: 90 - i })),
  judgeFn: async (_c: any, candidates: any[]) => ({
    scored: candidates.map(({ job }: any, i: number) => ({
      job,
      verdict: {
        score: 82 - i * 20,
        breakdown: { stack: 26, domain: 22, seniority: 17, roleType: 12, location: 5 },
        quotes: ["q"],
        matchedBullets: ["m"],
        missing: "",
      },
    })),
    unscored: 0,
  }),
  ...over,
});

const opts = { includeSeen: false, onStage: () => {} };

describe("runSearch", () => {
  it("returns ranked matches and a summary that accounts for every stage", async () => {
    const { sent, summary } = await runSearch(deps() as any, opts);
    expect(sent.map((s) => s.job.id)).toEqual(["s:1", "s:2"]);
    expect(summary.fetched).toBe(2);
    expect(summary.filtered).toBe(2);
    expect(summary.judged).toBe(2);
  });

  it("skips postings already recorded as sent", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    const { sent, summary } = await runSearch(d, opts);
    expect(sent.map((s) => s.job.id)).toEqual(["s:2"]);
    expect(summary.alreadySent).toBe(1);
  });

  it("ignores the seen store when includeSeen is set (/search all)", async () => {
    const d = deps() as any;
    d.store.markSent([{ id: "s:1", updatedAt: "2026-08-01T00:00:00Z" }]);
    const { sent } = await runSearch(d, { ...opts, includeSeen: true });
    expect(sent).toHaveLength(2);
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

  it("drops postings in an excluded department before any model call", async () => {
    const judgeFn = vi.fn(async () => ({ scored: [], unscored: 0 }));
    const d = deps({
      sources: [sourceOf([raw("1", { departments: ["Finance"] })])],
      judgeFn,
    }) as any;
    const { summary } = await runSearch(d, opts);
    expect(summary.filtered).toBe(0);
    expect(judgeFn).toHaveBeenCalledWith(expect.anything(), [], profile, expect.anything());
  });

  it("caps the judge stage at maxJudge", async () => {
    const many = Array.from({ length: 50 }, (_, i) => raw(String(i)));
    const judgeFn = vi.fn(async (_c: any, candidates: any[]) => ({
      scored: [],
      unscored: candidates.length,
    }));
    const d = deps({
      sources: [sourceOf(many)],
      profile: { ...profile, maxJudge: 5 },
      judgeFn,
    }) as any;
    await runSearch(d, opts);
    expect((judgeFn.mock.calls[0]![1] as any[]).length).toBe(5);
  });

  it("emits a stage label for each phase so progress can be shown", async () => {
    const labels: string[] = [];
    await runSearch(deps() as any, { includeSeen: false, onStage: (l) => labels.push(l) });
    expect(labels.length).toBeGreaterThanOrEqual(3);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/run.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the orchestration**

`src/run.ts`:

```ts
import { hardFilter } from "./pipeline/hardFilter.ts";
import { judge as defaultJudge } from "./pipeline/judge.ts";
import { normalize } from "./pipeline/normalize.ts";
import { rank } from "./pipeline/rank.ts";
import { screen as defaultScreen, type MessagesClient } from "./pipeline/screen.ts";
import type { Job, RunSummary, ScoredJob } from "./pipeline/types.ts";
import type { Profile } from "./profile/types.ts";
import type { JobSource } from "./sources/types.ts";
import type { SeenStore } from "./store/seen.ts";

export interface RunDeps {
  sources: JobSource[];
  profile: Profile;
  store: SeenStore;
  client: MessagesClient;
  screenFn?: typeof defaultScreen;
  judgeFn?: typeof defaultJudge;
}

export interface RunOptions {
  includeSeen: boolean;
  onStage: (label: string) => void;
}

export interface RunOutcome {
  sent: ScoredJob[];
  summary: RunSummary;
}

export async function runSearch(deps: RunDeps, opts: RunOptions): Promise<RunOutcome> {
  const screenFn = deps.screenFn ?? defaultScreen;
  const judgeFn = deps.judgeFn ?? defaultJudge;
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
  const screened = await screenFn(deps.client, fresh, deps.profile);
  const candidates = screened.slice(0, deps.profile.maxJudge);

  opts.onStage(`Scoring ${candidates.length} finalists…`);
  const { scored, unscored } = await judgeFn(deps.client, candidates, deps.profile, {
    onProgress: (done, total) => opts.onStage(`Scoring finalists… ${done}/${total}`),
  });

  const { sent, belowCount } = rank(scored, deps.profile);

  return {
    sent,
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

- [ ] **Step 4: Run the tests**

Run: `npx vitest run tests/run.test.ts`
Expected: 8 passing.

- [ ] **Step 5: Commit**

```bash
git add src/run.ts tests/run.test.ts
git commit -m "feat: orchestrate the search pipeline end to end"
```

---

### Task 14: Telegram bot, progress, and entry point

**Files:**
- Create: `src/telegram/progress.ts`, `src/telegram/bot.ts`, `src/index.ts`
- Test: `tests/telegram/progress.test.ts`, `tests/telegram/bot.test.ts`
- Create: `README.md`

**Interfaces:**
- Consumes: `runSearch` (Task 13), formatters (Task 12), `SeenStore` (Task 7), `loadEnv` (Task 1).
- Produces:
  - `createProgress(send: (text: string) => Promise<number>, edit: (id: number, text: string) => Promise<void>): { start(text: string): Promise<void>; update(text: string): Promise<void> }`
  - `createBot(deps: BotDeps): Bot` — grammY bot with `/search`, `/search all`, `/status`, `/reset`, `/help`.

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

  it("does nothing on update when start was never called", async () => {
    const edit = vi.fn();
    const p = createProgress(async () => 1, edit);
    await p.update("Filtering…");
    expect(edit).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run tests/telegram/progress.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 3: Write the progress helper**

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
        // A failed progress edit (rate limit, unchanged text) must never
        // abort the search that is producing the results.
      }
    },
  };
}
```

- [ ] **Step 4: Write the failing bot test**

`tests/telegram/bot.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { handleSearch, isAllowed } from "../../src/telegram/bot.ts";

describe("isAllowed", () => {
  it("accepts the configured chat", () => {
    expect(isAllowed(12345, 12345)).toBe(true);
  });

  it("rejects any other chat", () => {
    expect(isAllowed(999, 12345)).toBe(false);
  });
});

describe("handleSearch", () => {
  const scored = {
    job: {
      id: "s:1",
      sourceId: "s",
      title: "Staff Software Engineer",
      company: "Anthropic",
      location: "San Francisco, CA",
      locationTags: ["usa"],
      url: "https://example.com/1",
      text: "t",
      language: "en",
      departments: [],
      updatedAt: "2026-08-01T00:00:00Z",
    },
    verdict: {
      score: 82,
      breakdown: { stack: 26, domain: 22, seniority: 17, roleType: 12, location: 5 },
      quotes: ["q"],
      matchedBullets: ["m"],
      missing: "",
    },
    tier: "strong" as const,
  };

  const summary = {
    fetched: 1,
    filtered: 1,
    alreadySent: 0,
    screened: 1,
    judged: 1,
    unscored: 0,
    below: 0,
    sourceErrors: [],
  };

  function harness(over: Record<string, unknown> = {}) {
    const sendCard = vi.fn(async () => {});
    const markSent = vi.fn();
    return {
      sendCard,
      markSent,
      deps: {
        run: vi.fn(async () => ({ sent: [scored], summary })),
        sendCard,
        progress: { start: vi.fn(async () => {}), update: vi.fn(async () => {}) },
        markSent,
        ...over,
      },
    };
  }

  it("sends one card per match and then the summary", async () => {
    const { deps, sendCard } = harness();
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(2); // one card + the summary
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

  it("skips the seen store when running /search all", async () => {
    const { deps, markSent } = harness();
    await handleSearch(deps as any, { includeSeen: true });
    expect((deps.run as any).mock.calls[0][0].includeSeen).toBe(true);
    expect(markSent).not.toHaveBeenCalled();
  });

  it("still sends the summary when nothing matched", async () => {
    const { deps, sendCard } = harness({
      run: vi.fn(async () => ({ sent: [], summary: { ...summary, below: 5 } })),
    });
    await handleSearch(deps as any, { includeSeen: false });
    expect(sendCard).toHaveBeenCalledTimes(1);
    expect(sendCard.mock.calls[0]![0]).toContain("Nothing cleared the bar");
  });
});
```

- [ ] **Step 5: Run it and confirm it fails**

Run: `npx vitest run tests/telegram/bot.test.ts`
Expected: FAIL — module does not resolve.

- [ ] **Step 6: Write the bot**

`src/telegram/bot.ts`:

```ts
import { Bot } from "grammy";
import type { RunDeps, RunOutcome } from "../run.ts";
import { runSearch } from "../run.ts";
import type { Job } from "../pipeline/types.ts";
import type { SeenStore } from "../store/seen.ts";
import { formatCard, formatSummary } from "./format.ts";
import { createProgress, type Progress } from "./progress.ts";

export function isAllowed(chatId: number | undefined, allowed: number): boolean {
  return chatId === allowed;
}

export interface SearchDeps {
  run: (opts: { includeSeen: boolean; onStage: (l: string) => void }) => Promise<RunOutcome>;
  sendCard: (text: string) => Promise<void>;
  progress: Progress;
  markSent: (jobs: Job[]) => void;
}

export async function handleSearch(
  deps: SearchDeps,
  opts: { includeSeen: boolean },
): Promise<void> {
  await deps.progress.start("🔍 Searching…");

  const { sent, summary } = await deps.run({
    includeSeen: opts.includeSeen,
    onStage: (label) => void deps.progress.update(`🔍 ${label}`),
  });

  for (const scored of sent) {
    await deps.sendCard(formatCard(scored));
  }
  await deps.sendCard(formatSummary(summary, sent.length));

  // Only after every card is delivered — a Telegram failure must not consume
  // a match. /search all deliberately leaves the history untouched.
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
  "/status — how many postings have been sent so far",
  "/reset — clear the history so everything counts as new",
  "/help — this list",
].join("\n");

export function createBot(deps: BotDeps): Bot {
  const bot = new Bot(deps.token);
  let running = false;

  bot.use(async (ctx, next) => {
    if (!isAllowed(ctx.chat?.id, deps.allowedChatId)) {
      if (ctx.chat) {
        await ctx.reply(`This bot is private. Your chat id is ${ctx.chat.id}.`);
      }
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
          run: (opts) => runSearch(deps.runDeps, opts),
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
import { loadProfile } from "./profile/loadProfile.ts";
import { loadSources } from "./sources/registry.ts";
import { openSeenStore } from "./store/seen.ts";
import { createBot } from "./telegram/bot.ts";
import type { MessagesClient } from "./pipeline/screen.ts";

const env = loadEnv(process.env);

const profile = loadProfile(
  readFileSync(new URL("../../about-me.md", import.meta.url), "utf8"),
  readFileSync(new URL("../config/profile.yaml", import.meta.url), "utf8"),
);
const sources = loadSources(
  readFileSync(new URL("../config/sources.yaml", import.meta.url), "utf8"),
);

const store = openSeenStore(new URL("../seen.sqlite", import.meta.url).pathname);
const client = new Anthropic({ apiKey: env.anthropicApiKey }) as unknown as MessagesClient;

const bot = createBot({
  token: env.telegramBotToken,
  allowedChatId: env.allowedChatId,
  runDeps: { sources, profile, store, client },
  store,
});

process.once("SIGINT", () => {
  void bot.stop();
  store.close();
});
process.once("SIGTERM", () => {
  void bot.stop();
  store.close();
});

console.log(
  `Loaded ${profile.bullets.length} experience bullets and ${sources.length} source(s). Listening…`,
);
await bot.start();
```

`about-me.md` lives one level above the repository, so the path is `../../about-me.md` relative to `src/`. If the file is later copied into the repo, change this one line.

- [ ] **Step 8: Write the README**

`README.md`:

```markdown
# Job Searcher Bot

Pulls open positions from configured career sites, scores them against
`about-me.md` with a rubric, and sends the strongest matches to Telegram.

## Setup

1. `npm install`
2. `cp .env.example .env` and fill in:
   - `TELEGRAM_BOT_TOKEN` — from @BotFather
   - `ANTHROPIC_API_KEY`
   - `TELEGRAM_ALLOWED_CHAT_ID` — message the bot once; it replies with your id
3. Review `config/profile.yaml` — especially the proficiency map and thresholds.
4. `npm start`

## Commands

| Command | Behaviour |
|---|---|
| `/search` | Score new postings and send the matches |
| `/search all` | Send the current top matches, ignoring history |
| `/status` | How many postings have been sent so far |
| `/reset` | Clear the history |
| `/help` | Command list |

Design: `docs/specs/2026-08-15-job-searcher-design.md`.
```

- [ ] **Step 9: Run the whole suite and the type-checker**

Run: `npm test && npm run typecheck`
Expected: every test passing, no type errors.

- [ ] **Step 10: Commit**

```bash
git add src/telegram src/index.ts tests/telegram README.md
git commit -m "feat: Telegram bot with progress updates and commands"
```

---

### Task 15: End-to-end verification against the live board

**Files:**
- Create: `tests/e2e/pipeline.test.ts`
- Modify: nothing.

**Interfaces:**
- Consumes: everything.
- Produces: no new exports — this is the integration gate.

The end-to-end test uses the board fixture and mocked model calls, so it runs offline in CI. The live run is a manual step, because it spends money and needs real credentials.

- [ ] **Step 1: Write the end-to-end test**

`tests/e2e/pipeline.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runSearch } from "../../src/run.ts";
import { loadProfile } from "../../src/profile/loadProfile.ts";
import { createGreenhouseSource } from "../../src/sources/greenhouse.ts";
import { openSeenStore } from "../../src/store/seen.ts";
import { formatCard } from "../../src/telegram/format.ts";

const board = readFileSync(
  new URL("../fixtures/greenhouse-board.json", import.meta.url),
  "utf8",
);
const aboutMe = readFileSync(
  new URL("../fixtures/about-me-sample.md", import.meta.url),
  "utf8",
);
const profileYaml = readFileSync(
  new URL("../../config/profile.yaml", import.meta.url),
  "utf8",
);

const verdict = {
  score: 82,
  breakdown: { stack: 26, domain: 22, seniority: 17, roleType: 12, location: 5 },
  quotes: ["8+ years as a Fullstack engineer"],
  matchedBullets: ["Delivered a pipeline to production"],
  missing: "no HR-domain experience",
};

describe("end to end", () => {
  it("goes from a board payload to a rendered card without a live model call", async () => {
    const profile = loadProfile(aboutMe, profileYaml);
    const store = openSeenStore(":memory:");

    const parse = vi.fn(async (params: any) => {
      const isScreen = String(params.model).includes("haiku");
      if (isScreen) {
        const ids = String(params.messages[0].content)
          .match(/ID: (\S+)/g)!
          .map((m) => m.slice(4));
        return {
          stop_reason: "end_turn",
          parsed_output: { scores: ids.map((id) => ({ id, score: 90 })) },
        };
      }
      return { stop_reason: "end_turn", parsed_output: verdict };
    });

    const source = createGreenhouseSource({
      id: "anthropic",
      company: "Anthropic",
      board: "anthropic",
      fetchFn: (async () => new Response(board, { status: 200 })) as unknown as typeof fetch,
    });

    const { sent, summary } = await runSearch(
      { sources: [source], profile, store, client: { messages: { parse } } as any },
      { includeSeen: false, onStage: () => {} },
    );

    expect(summary.fetched).toBeGreaterThan(0);
    expect(sent.length).toBeGreaterThan(0);
    expect(formatCard(sent[0]!)).toContain("🟢 82 ·");

    // The seen store is only written by the Telegram layer, after delivery.
    expect(store.count()).toBe(0);

    // Both stages used the same cached prefix shape.
    for (const call of parse.mock.calls) {
      expect((call[0] as any).system[0].cache_control).toEqual({ type: "ephemeral" });
    }
    store.close();
  });
});
```

- [ ] **Step 2: Run the whole suite**

Run: `npm test`
Expected: every test passing, including the new end-to-end case.

- [ ] **Step 3: Run the live smoke test (manual, spends money)**

With `.env` filled in, run `npm start`, message the bot `/help`, then `/search`. Verify:

- the status message is edited in place through the stages rather than posting a new message each time
- cards render with tier marker, score, breakdown, quotes, and a working link
- the summary numbers add up: `filtered − alreadySent` should equal what went into screening
- a second `/search` immediately after reports zero new matches (D-6 dedup works)
- `/search all` returns the same top-N again

Record the actual cost from the Anthropic console alongside the token counts. Expected order of magnitude is **$1-2** per full run; if it is above $5, stop and report — something is not hitting the cache.

- [ ] **Step 4: Commit**

```bash
git add tests/e2e
git commit -m "test: end-to-end pipeline verification with mocked model calls"
```

---

## Deferred by this plan

Recorded so v1 does not start from a blank page. All are in the spec's "Deferred to v1" section.

- Web UI for per-user credentials, and Vercel deployment (forces webhooks; forces streaming cards).
- Customisation of source links, locations, and the resume through that UI.
- Additional sources — the `JobSource` interface exists, only the Greenhouse adapter is written.
- A `/why <id>` command to re-explain a single verdict. Not in the spec; noted because the judge already produces everything it would need.
