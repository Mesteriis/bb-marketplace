// P8-02: русские строки области backup — по строке на ключ, без латиницы-заглушек.
import { describe, expect, it } from "vitest";
import { BACKUP_KEYS } from "../../../core/i18n/keys/backup.ts";
import { BACKUP_RU } from "./backup.ts";

describe("русские строки области backup", () => {
  it("у каждого ключа есть непустая строка и лишних нет", () => {
    expect(Object.keys(BACKUP_RU).sort()).toEqual([...BACKUP_KEYS].sort());
    for (const text of Object.values(BACKUP_RU)) expect(text.trim().length).toBeGreaterThan(0);
  });
  it("доля кириллицы среди букв не ниже 0,6 (ПТУ-9)", () => {
    for (const text of Object.values(BACKUP_RU)) {
      const letters = text.match(/\p{L}/gu) ?? [];
      const cyrillic = text.match(/\p{Script=Cyrillic}/gu) ?? [];
      expect(cyrillic.length / letters.length).toBeGreaterThanOrEqual(0.6);
    }
  });
});
