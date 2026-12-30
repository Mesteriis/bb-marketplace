// P3B-01, проверка (4): подтверждение ожидания не называет команду выполненной.
import { describe, expect, it } from "vitest";
import { APPLICATION_KEYS } from "../../../core/i18n/keys/application.ts";
import { APPLICATION_RU } from "./application.ts";

describe("русские строки области application", () => {
  it("у каждого ключа есть непустая строка и лишних нет", () => {
    expect(Object.keys(APPLICATION_RU).sort()).toEqual([...APPLICATION_KEYS].sort());
    for (const text of Object.values(APPLICATION_RU)) expect(text.trim().length).toBeGreaterThan(0);
  });
  it("status.pending не содержит слов «выполнено» и «в работе»", () => {
    expect(APPLICATION_RU["status.pending"]).toBe("Отправляется, ожидает подтверждения");
    expect(APPLICATION_RU["status.pending"]).not.toMatch(/выполнен|в работе/i);
  });
  it("оригинальный текст ошибки адаптера в строку не подставляется", () => {
    expect(APPLICATION_RU["error.adapter_rejected"]).not.toMatch(/\{original_detail\}|HTTP/);
  });
});

// T217 R2-01: новая строка internal_error (решение архитектора T217); «исход неизвестен» — только у outcome_unknown.
describe("строка internal_error", () => {
  it("литерал карточки P3B-02; «исход неизвестен» только у outcome_unknown", () => {
    expect(APPLICATION_RU["error.internal_error"]).toBe(
      "Внутренняя ошибка: команда не выполнена, изменений нет. Повторите её; если ошибка повторится, сообщите разработчику.",
    );
    const unknownMentions = Object.entries(APPLICATION_RU).filter(([, v]) => /исход[а-я]* неизвестен/i.test(v)).map(([k]) => k);
    // D1010: у ответа транспорта о непредвиденном сбое свой ключ с тем же смыслом.
    expect(unknownMentions).toEqual(["status.outcome_unknown", "error.outcome_unknown"]);
  });
});
