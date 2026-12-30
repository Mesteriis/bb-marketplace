import { describe, expect, it } from "vitest";
import { specialistReportFault } from "./reports.ts";

describe("отчёт последнего захода специалиста", () => {
  const reproduced = { reproduced: true, cause: "Два обхода списка", fix: "Один обход", regression: "Пустой список проверен" };

  it("слова об успехе без воспроизведения не запускают проверки", () => {
    expect(specialistReportFault({ result: "pass", summary: "Не воспроизвёл", diagnosis: { reproduced: false } }, null))
      .toBe("Специалист не подтвердил воспроизведение");
  });

  it("замер 120 мс без итогового значения оставляет вопрос", () => {
    expect(specialistReportFault({
      result: "pass", summary: "Ускорено", diagnosis: { ...reproduced, performance: { conditions: "1000 строк, одна машина", before: 120, unit: "мс" } },
    }, "Снизить задержку ответа")).toBe("Замер специалиста неполон: нужны одинаковые условия, единица, «до» и «после»");
  });

  it("замер 120 → 70 мс под теми же условиями допускает обычные проверки", () => {
    expect(specialistReportFault({
      result: "pass", summary: "Ускорено",
      diagnosis: { ...reproduced, performance: { conditions: "1000 строк, одна машина", before: 120, after: 70, unit: "мс" } },
    }, "Снизить задержку ответа")).toBeUndefined();
  });
});
