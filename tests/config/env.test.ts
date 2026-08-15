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

describe("loadEnv guards against the bot's own id in the allowed-chat slot", () => {
  it("rejects a chat id equal to the bot id embedded in the token", () => {
    expect(() =>
      loadEnv({
        TELEGRAM_BOT_TOKEN: "8541022367:AAHsecretsecretsecret",
        ANTHROPIC_API_KEY: "sk-ant-key",
        TELEGRAM_ALLOWED_CHAT_ID: "8541022367",
      }),
    ).toThrow(/own id/i);
  });

  it("accepts a genuine user id alongside the same token", () => {
    expect(
      loadEnv({
        TELEGRAM_BOT_TOKEN: "8541022367:AAHsecretsecretsecret",
        ANTHROPIC_API_KEY: "sk-ant-key",
        TELEGRAM_ALLOWED_CHAT_ID: "123456789",
      }).allowedChatId,
    ).toBe(123456789);
  });
});
