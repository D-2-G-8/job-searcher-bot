import { describe, expect, it } from "vitest";
import { detectLanguage } from "../../src/pipeline/detectLanguage.ts";

describe("detectLanguage", () => {
  it("classifies an English posting", () => {
    expect(
      detectLanguage("Responsibilities: Design and ship billing capabilities end to end."),
    ).toBe("en");
  });

  it("classifies a Russian posting", () => {
    expect(
      detectLanguage("Обязанности: проектировать и развивать распределённые сервисы."),
    ).toBe("ru");
  });

  it("classifies a mostly-English posting with borrowed terms as English", () => {
    expect(
      detectLanguage(
        "We are looking for a Staff Software Engineer. Стек: Node.js, Kafka.",
      ),
    ).toBe("en");
  });

  it("falls back to English on empty text rather than throwing", () => {
    expect(detectLanguage("")).toBe("en");
  });
});
