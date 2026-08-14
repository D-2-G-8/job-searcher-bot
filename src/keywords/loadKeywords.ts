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
