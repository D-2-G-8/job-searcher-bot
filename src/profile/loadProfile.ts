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
