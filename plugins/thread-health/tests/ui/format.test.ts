import { describe, expect, it } from "vitest";
import {
  bannerTitle,
  formatMb,
  formatSignValue,
  formatThreshold,
  signName,
  severityLabel,
  stepLabel,
} from "../../src/ui/format.ts";
import type { Severity } from "../../src/core/types.ts";
import { contextOk, dropsWarn, heavyCritical, slowOk } from "./fixtures.ts";

describe("formatMb", () => {
  it.each([
    [59_600_000, "59,6 МБ"],
    [8_000_000, "8 МБ"],
    [999, "0 МБ"],
  ])("formats %i bytes as %s", (bytes, expected) => {
    expect(formatMb(bytes)).toBe(expected);
  });
});

describe("stepLabel", () => {
  it.each([
    ["asking-old", "Старый агент пишет передачу…"],
    ["spawning", "Создаётся новый тред…"],
    ["waiting-copy", "Новый агент копирует файлы…"],
    ["archived", "Перенос завершён, старый тред в архиве"],
    ["moved", "Работа перенесена"],
    ["failed", "Перенос остановлен"],
  ] as const)("%s reads %s", (step, expected) => {
    expect(stepLabel(step)).toBe(expected);
  });
});

describe("signName", () => {
  it("names the four signs in Russian", () => {
    expect(["heavy-history", "stream-drops", "context-limit", "slow-start"].map((id) => signName(id as never))).toEqual([
      "Тяжёлая история",
      "Обрывы потока",
      "Контекст на пределе",
      "Медленный ответ",
    ]);
  });
});

describe("formatSignValue", () => {
  it("formats each sign in its own unit", () => {
    expect(formatSignValue(heavyCritical)).toBe("59,6 МБ");
    expect(formatSignValue(dropsWarn)).toBe("10");
    expect(formatSignValue(contextOk)).toBe("40%");
    expect(formatSignValue(slowOk)).toBe("83 с");
  });
  it("says there is no data for unknown or null values", () => {
    expect(formatSignValue({ ...heavyCritical, severity: "unknown", value: null })).toBe("нет данных");
    expect(formatSignValue({ ...slowOk, value: null })).toBe("нет данных");
    expect(formatSignValue({ ...contextOk, severity: "unknown", value: 12 })).toBe("нет данных");
  });
});

describe("formatThreshold", () => {
  it("shows warn and critical in the unit of the value", () => {
    expect(formatThreshold(heavyCritical)).toBe("8 МБ / 32 МБ");
    expect(formatThreshold(contextOk)).toBe("85% / 95%");
    expect(formatThreshold(slowOk)).toBe("45 с");
    expect(formatThreshold(dropsWarn)).toBe("3 обрыва / 2 хода подряд");
  });
  it.each([
    [1, 1, "1 обрыв / 1 ход подряд"],
    [5, 5, "5 обрывов / 5 ходов подряд"],
    [21, 22, "21 обрыв / 22 хода подряд"],
    [11, 12, "11 обрывов / 12 ходов подряд"],
  ])("declines the words for %i and %i", (warnAt, criticalAt, expected) => {
    expect(formatThreshold({ ...dropsWarn, warnAt, criticalAt })).toBe(expected);
  });
  it("shows only the warn limit when there is no critical one", () => {
    expect(formatThreshold({ ...dropsWarn, warnAt: 3, criticalAt: null })).toBe("3 обрыва");
  });
});

describe("bannerTitle", () => {
  it("joins the two most severe signs, critical before warn", () => {
    expect(bannerTitle([dropsWarn, contextOk, heavyCritical, slowOk])).toBe(
      "Тред перегружен: Каждый запрос несёт 59,6 МБ вложений; 10 обрывов потока за последние ходы",
    );
  });
  it("breaks ties by sign order and never uses ok or unknown signs", () => {
    const contextWarn = { ...contextOk, severity: "warn" as const, text: "Контекст заполнен на 90%" };
    const slowWarn = { ...slowOk, severity: "warn" as const, text: "Ответ начинается с задержкой 83 с" };
    expect(bannerTitle([slowWarn, contextWarn, dropsWarn])).toBe(
      "Тред перегружен: 10 обрывов потока за последние ходы; Контекст заполнен на 90%",
    );
    expect(bannerTitle([{ ...heavyCritical, severity: "unknown" }, contextOk])).toBe("Тред перегружен");
  });

  it("names the state of a sign in words", () => {
    expect(["ok", "warn", "critical", "unknown"].map((severity) => severityLabel(severity as Severity))).toEqual([
      "норма",
      "внимание",
      "критично",
      "нет данных",
    ]);
  });
});
