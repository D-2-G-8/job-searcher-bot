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
