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
  return {
    telegramBotToken: required(source, "TELEGRAM_BOT_TOKEN"),
    anthropicApiKey: required(source, "ANTHROPIC_API_KEY"),
    allowedChatId,
  };
}
