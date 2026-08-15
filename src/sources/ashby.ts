import { createHash } from "node:crypto";
import { z } from "zod";
import type { JobSource, RawJob } from "./types.ts";

const boardSchema = z.object({
  jobs: z.array(
    z.object({
      id: z.union([z.number(), z.string()]),
      title: z.string(),
      department: z.string().nullable().optional(),
      team: z.string().nullable().optional(),
      location: z.string().nullable().optional(),
      secondaryLocations: z
        .array(z.object({ location: z.string() }))
        .nullable()
        .optional(),
      isListed: z.boolean().nullable().optional(),
      isRemote: z.boolean().nullable().optional(),
      workplaceType: z.string().nullable().optional(),
      jobUrl: z.string().nullable().optional(),
      applyUrl: z.string().nullable().optional(),
      descriptionHtml: z.string().nullable().optional(),
    }),
  ),
});

export interface AshbyOptions {
  id: string;
  company: string;
  board: string;
  fetchFn?: typeof fetch;
}

export function createAshbySource(opts: AshbyOptions): JobSource {
  const doFetch = opts.fetchFn ?? fetch;
  const url = `https://api.ashbyhq.com/posting-api/job-board/${opts.board}`;

  return {
    id: opts.id,
    company: opts.company,
    escapeDepth: 1,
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
      return parsed.data.jobs
        .filter((job) => job.isListed !== false)
        .map((job) => {
          // The employer's own `workplaceType` is the authority on
          // remote/hybrid — `isRemote` alone over-fires: Ashby sets it true
          // for Hybrid roles too, which blindly appending "Remote" would
          // mislabel as fully remote. `isRemote` is only consulted when
          // `workplaceType` is missing entirely.
          let workplaceTag: string | null = null;
          if (job.workplaceType === "Remote") workplaceTag = "Remote";
          else if (job.workplaceType === "Hybrid") workplaceTag = "Hybrid";
          else if (job.workplaceType == null && job.isRemote === true) workplaceTag = "Remote";

          const location = [
            job.location ?? "",
            ...(job.secondaryLocations ?? []).map((l) => l.location),
            ...(workplaceTag ? [workplaceTag] : []),
          ]
            .filter((part) => part !== "")
            .join(" | ");
          const departments = [job.department ?? "", job.team ?? ""].filter(
            (d, idx, arr) => d !== "" && arr.indexOf(d) === idx,
          );
          const contentHtml = job.descriptionHtml ?? "";
          const url = job.jobUrl ?? job.applyUrl ?? "";
          // Ashby's job object carries no updated-at-like field, only
          // `publishedAt`. Spec D-6 keys dedup on (id, updatedAt) so an
          // *edited* posting resurfaces; handing it `publishedAt` would
          // never change on an edit, silently breaking that guarantee. A
          // short content hash changes exactly when the posting's content
          // changes, which is what D-6 actually needs.
          const updatedAt = createHash("sha256")
            .update(`${job.title} ${location} ${contentHtml}`)
            .digest("hex")
            .slice(0, 16);
          return {
            id: String(job.id),
            title: job.title,
            location,
            url,
            contentHtml,
            departments,
            updatedAt,
          };
        });
    },
  };
}
