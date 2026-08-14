import type { ExperienceBullet } from "./types.ts";

const MIN_COLUMNS = 3;

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isSeparator(cells: string[]): boolean {
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

export function parseAboutMe(markdown: string): ExperienceBullet[] {
  const rows = markdown
    .split("\n")
    .filter((line) => line.trim().startsWith("|"))
    .map(splitRow)
    .filter((cells) => !isSeparator(cells));

  if (rows.length === 0) {
    throw new Error("No table found in about-me.md — expected pipe-delimited rows.");
  }

  const header = rows[0]!;
  if (header.length < MIN_COLUMNS) {
    throw new Error(
      `about-me.md table has ${header.length} columns; at least ${MIN_COLUMNS} are needed ` +
        "(company, Russian bullet, English bullet).",
    );
  }

  return rows.slice(1).map((cells, index) => {
    if (cells.length < header.length) {
      throw new Error(
        `Row ${index + 2} has ${cells.length} columns but header has ${header.length}. ` +
          `First cell: "${cells[0] ?? ""}"`,
      );
    }
    return {
      company: cells[0] ?? "",
      ru: cells[cells.length - 2] ?? "",
      en: cells[cells.length - 1] ?? "",
    };
  });
}
