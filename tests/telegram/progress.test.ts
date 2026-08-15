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
