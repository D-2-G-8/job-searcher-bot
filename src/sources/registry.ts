import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { createAshbySource } from "./ashby.ts";
import { createGreenhouseSource } from "./greenhouse.ts";
import type { JobSource } from "./types.ts";

const schema = z.object({
  sources: z.array(
    z.object({
      id: z.string().min(1),
      company: z.string().min(1),
      type: z.enum(["greenhouse", "ashby"]),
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
  return parsed.data.sources.map((s) => {
    switch (s.type) {
      case "greenhouse":
        return createGreenhouseSource({ id: s.id, company: s.company, board: s.board, fetchFn });
      case "ashby":
        return createAshbySource({ id: s.id, company: s.company, board: s.board, fetchFn });
    }
  });
}
