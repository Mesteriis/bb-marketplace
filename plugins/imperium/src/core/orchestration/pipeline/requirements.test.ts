import { describe, expect, it } from "vitest";
import { parseRequirements } from "./requirements.ts";

describe("раздел требований аналитика", () => {
  it("оставляет заголовки внутри примеров текстом предыдущего пункта", () => {
    const result = parseRequirements([
      "## Требования", "### R1 Рабочий пункт", "", "    ### R8 Данные", "\t### R9 Данные",
      "```md", "### R10 Данные", "```", "### R2 Следующий пункт",
    ].join("\n"));
    expect(result.ok && result.items.map(({ id }) => id)).toEqual(["R1", "R2"]);
    expect(result.ok && result.items[0]?.notes).toContain("### R8 Данные");
  });

  it("не закрывает раздел на заголовке второго уровня с кодовым отступом", () => {
    const result = parseRequirements(["## Требования", "### R1 Первый", "", "    ## Пример", "", "### R2 Второй", "## Конец"].join("\n"));
    expect(result.ok && result.items.map(({ id }) => id)).toEqual(["R1", "R2"]);
    expect(result.ok && result.items[0]?.notes).toEqual(["## Пример"]);
  });
  it("сохраняет номера, дополнительные строки и пометки до следующего раздела", () => {
    expect(parseRequirements([
      "# Заявка", "## Требования", "", "### R2 Фильтр переживает перезапуск",
      "Проверка — перезапустить приложение.", "Примечание к сценарию.", "",
      "### R7 Поиск находит запись", "Ожидается — одна запись.", "## Вне задачи", "### R2 Не читать",
    ].join("\r\n"))).toEqual({ ok: true, items: [
      { id: "R2", title: "Фильтр переживает перезапуск", check: "перезапустить приложение.", expected: null,
        notes: ["Примечание к сценарию."], missing: ["expected"] },
      { id: "R7", title: "Поиск находит запись", check: null, expected: "одна запись.", notes: [], missing: ["check"] },
    ] });
  });

  it.each([
    ["# Без раздела\n### R1 Чужой заголовок", { ok: false, code: "missing_requirements" }],
    ["## Требования\nЗаметка\n## Вне задачи\n### R1 Пункт", { ok: false, code: "empty_requirements" }],
    ["## Требования\n### R1 Пункт\n### R1 Повтор", { ok: false, code: "duplicate_requirement", ids: ["R1"] }],
    ["## Требования\n### R1", { ok: false, code: "untitled_requirement", ids: ["R1"] }],
    ["## Требования\n### R1 ###", { ok: false, code: "untitled_requirement", ids: ["R1"] }],
  ])("возвращает только определённый отказ по содержанию", (source, error) => {
    expect(parseRequirements(source)).toEqual(error);
  });
});
