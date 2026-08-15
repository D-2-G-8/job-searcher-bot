export interface Env {
  telegramBotToken: string;
  anthropicApiKey: string;
  allowedChatId: number;
}

function required(source: NodeJS.ProcessEnv, name: string): string {
  const value = source[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`,
    );
  }
  return value;
}

export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const rawChatId = required(source, "TELEGRAM_ALLOWED_CHAT_ID");
  const allowedChatId = Number(rawChatId);
  if (!Number.isInteger(allowedChatId)) {
    throw new Error(
      `TELEGRAM_ALLOWED_CHAT_ID must be an integer, got ${JSON.stringify(rawChatId)}.`,
    );
  }
  const telegramBotToken = required(source, "TELEGRAM_BOT_TOKEN");

  // A bot token is "<bot id>:<secret>", so the bot's own id is easy to copy
  // into the allowed-chat slot by mistake. That mistake is invisible at every
  // later stage: it is a valid integer, the bot boots and polls normally, and
  // then ignores every command because the owner is not the allowed sender.
  // Nothing downstream can distinguish it from "the wrong person is typing".
  if (String(allowedChatId) === telegramBotToken.split(":")[0]) {
    throw new Error(
      "TELEGRAM_ALLOWED_CHAT_ID is the bot's own id, taken from TELEGRAM_BOT_TOKEN. " +
        "It must be YOUR Telegram user id — the account that types /search. " +
        "Message @userinfobot to get it.",
    );
  }

  return {
    telegramBotToken,
    anthropicApiKey: required(source, "ANTHROPIC_API_KEY"),
    allowedChatId,
  };
}
