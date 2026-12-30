// P3B-13 (8б): сторож писателей опубликованных ревизий профиля. Запись `question.answer` в ревизии, опубликованной до карточки,
// стала бы правом без решения владельца. Писатель один — хранилище профилей (P6A-10b): черновик собирается из прав роли в пределах
// шаблона, а любое расширение публикуется только с подтверждённым владельцем перечнем (`grant.expand`).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const ALLOWED_WRITERS: readonly string[] = ["core/storage/profiles.ts"];
const writes = (source: string): boolean => /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE)\s+["'`]?agent_profile_revision\b/i.test(source);

describe("писатели ревизий профиля", () => {
  it.each([
    ["INSERT INTO agent_profile_revision (id) VALUES (?)", true], ["insert or replace into agent_profile_revision values (1)", true],
    ["UPDATE agent_profile_revision SET state = 'published'", true], ["SELECT id FROM agent_profile_revision", false],
  ])("разбор: %j → %s", (source, found) => {
    expect(writes(source)).toBe(found);
  });

  it("в src вне тестов писателей нет: появившийся назван файлом", () => {
    const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.filter((file) => writes(readFileSync(`${SRC}${file}`, "utf8")))).toEqual(ALLOWED_WRITERS);
  });
});
