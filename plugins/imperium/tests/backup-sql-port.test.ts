// P8-02d, проверка (4): операторы копии живут только в `types.ts` (описание порта) и в адаптере. Остальные файлы каталога
// `backup/` (кроме тестов) не содержат ни `ATTACH`, ни `VACUUM`, ни `DETACH` — ни в коде, ни в комментариях, ни в сообщениях —
// и не берут `SqlPort`/`Tx` для этих операторов.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "core", "storage", "backup");
const sources = readdirSync(here).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "types.ts");

describe("узкий порт копии: нет сырых операторов копии вне types.ts и адаптера", () => {
  it("в каталоге есть run.ts и verify.ts среди проверяемых файлов", () => {
    expect(sources).toContain("run.ts");
    expect(sources).toContain("verify.ts");
  });

  for (const file of sources) {
    it(`${file}: нет ATTACH, VACUUM, DETACH`, () => {
      const text = readFileSync(join(here, file), "utf8");
      expect(text.match(/\b(ATTACH|VACUUM|DETACH)\b/g) ?? []).toEqual([]);
      // Операторы, написанные строчными буквами, тоже не допускаются (вызовы методов порта `attach(...)` — не операторы).
      expect(text.match(/\b(attach\s+database|vacuum\s+into|detach\s+database)\b/gi) ?? []).toEqual([]);
    });
  }

  it("run.ts и verify.ts не пишут схему копии и PRAGMA текстом (маршрут запросов проверяет run.test.ts, «P8-02d (T552-06)»)", () => {
    for (const file of ["run.ts", "verify.ts"]) {
      const text = readFileSync(join(here, file), "utf8");
      expect(text, file).not.toMatch(/\bbk\./);
      expect(text, file).not.toMatch(/PRAGMA\s/i);
    }
  });
});
