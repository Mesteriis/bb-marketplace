// P31-02: русские строки области federation — по строке на ключ.
import { describe, expect, it } from "vitest";
import { FEDERATION_KEYS } from "../../../core/i18n/keys/federation.ts";
import { FEDERATION_RU } from "./federation.ts";

describe("русские строки области federation", () => {
  it("у каждого ключа есть непустая строка и лишних нет", () => {
    expect(Object.keys(FEDERATION_RU).sort()).toEqual([...FEDERATION_KEYS].sort());
    for (const text of Object.values(FEDERATION_RU)) expect(text.trim().length).toBeGreaterThan(0);
  });
  it("доля кириллицы среди букв не ниже 0,6 (ПТУ-9)", () => {
    for (const text of Object.values(FEDERATION_RU)) {
      const letters = text.match(/\p{L}/gu) ?? [];
      const cyrillic = text.match(/\p{Script=Cyrillic}/gu) ?? [];
      expect(cyrillic.length / letters.length).toBeGreaterThanOrEqual(0.6);
    }
  });
});
