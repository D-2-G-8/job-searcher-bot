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
