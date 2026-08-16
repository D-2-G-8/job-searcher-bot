import { describe, expect, it, vi } from "vitest";
import { createProgress } from "../../src/telegram/progress.ts";

/** A controllable clock so throttle-window tests are deterministic. */
function clock(startMs = 0) {
  let t = startMs;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("createProgress", () => {
  it("sends once and edits immediately when calls are spaced past the throttle window", async () => {
    const send = vi.fn(async () => 42);
    const edit = vi.fn(async () => {});
    const c = clock();
    const p = createProgress(send, edit, { now: c.now });

    await p.start("Searching…");
    c.advance(1000);
    await p.update("Filtering…");
    c.advance(1000);
    await p.update("Scoring…");

    expect(send).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(edit).toHaveBeenLastCalledWith(42, "Scoring…");
  });

  it("throttles edits arriving inside one second of the last one — no immediate edit", async () => {
    const edit = vi.fn(async () => {});
    const c = clock();
    const p = createProgress(async () => 42, edit, { now: c.now });

    await p.start("Searching…");
    await p.update("A");
    c.advance(200);
    await p.update("B");
    c.advance(200);
    await p.update("C");

    // All three arrived inside the same 1s window as start() — none edited.
    expect(edit).not.toHaveBeenCalled();
  });

  it("flush() delivers the latest throttled text, and only that one", async () => {
    const edit = vi.fn(async () => {});
    const c = clock();
    const p = createProgress(async () => 42, edit, { now: c.now });

    await p.start("Searching…");
    await p.update("A");
    c.advance(100);
    await p.update("B");
    c.advance(100);
    await p.update("C");
    expect(edit).not.toHaveBeenCalled();

    await p.flush();

    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledWith(42, "C");
  });

  it("flush() is a no-op when nothing is pending", async () => {
    const edit = vi.fn(async () => {});
    const c = clock();
    const p = createProgress(async () => 42, edit, { now: c.now });

    await p.start("Searching…");
    c.advance(2000);
    await p.update("A");
    expect(edit).toHaveBeenCalledTimes(1);
    edit.mockClear();

    await p.flush();

    expect(edit).not.toHaveBeenCalled();
  });

  it("a later update() past the throttle window delivers immediately, without needing flush", async () => {
    const edit = vi.fn(async () => {});
    const c = clock();
    const p = createProgress(async () => 42, edit, { now: c.now });

    await p.start("Searching…");
    await p.update("A"); // throttled, held as pending
    c.advance(1000);
    await p.update("B"); // past the window -> immediate, and clears the pending "A"

    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledWith(42, "B");

    // "A" was superseded, not queued behind "B" — flush() has nothing left.
    edit.mockClear();
    await p.flush();
    expect(edit).not.toHaveBeenCalled();
  });

  it("swallows an edit failure so a rate limit does not kill the run", async () => {
    const c = clock();
    const p = createProgress(
      async () => 42,
      async () => {
        throw new Error("429 Too Many Requests");
      },
      { now: c.now },
    );
    await p.start("Searching…");
    c.advance(2000);
    await expect(p.update("Filtering…")).resolves.toBeUndefined();
  });

  it("swallows an edit failure during flush() too", async () => {
    const c = clock();
    const p = createProgress(
      async () => 42,
      async () => {
        throw new Error("429 Too Many Requests");
      },
      { now: c.now },
    );
    await p.start("Searching…");
    await p.update("A"); // throttled
    await expect(p.flush()).resolves.toBeUndefined();
  });

  it("skips an edit that would not change the text", async () => {
    const edit = vi.fn(async () => {});
    const c = clock();
    const p = createProgress(async () => 1, edit, { now: c.now });
    await p.start("Searching…");
    c.advance(2000);
    await p.update("Searching…");
    expect(edit).not.toHaveBeenCalled();
  });

  it("does nothing on update when start was never called", async () => {
    const edit = vi.fn();
    await createProgress(async () => 1, edit).update("Filtering…");
    expect(edit).not.toHaveBeenCalled();
  });

  it("does nothing on flush when start was never called", async () => {
    const edit = vi.fn();
    await createProgress(async () => 1, edit).flush();
    expect(edit).not.toHaveBeenCalled();
  });
});
