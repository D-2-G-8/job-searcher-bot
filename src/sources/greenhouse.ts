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
    escapeDepth: 2,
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
