import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { parseAboutMe } from "./parseAboutMe.ts";
import type { Profile } from "./types.ts";

const configSchema = z
  .object({
    target: z.string().min(1),
    stopWords: z.array(z.string()).default([]),
    excludedDepartments: z.array(z.string()).default([]),
    excludedRoles: z.array(z.string()).default([]),
    excludedRolesStrict: z.array(z.string()).default([]),
    screenFloor: z.number().int().min(0).default(3),
    thresholds: z.object({
      apply: z.number().int().min(0).max(100),
      close: z.number().int().min(0).max(100),
    }),
    topN: z.number().int().positive(),
    maxJudge: z.number().int().positive(),
    language: z.enum(["en", "ru"]).default("en"),
  })
  .refine((c) => c.thresholds.close <= c.thresholds.apply, {
    message: "thresholds.close must not exceed thresholds.apply",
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
