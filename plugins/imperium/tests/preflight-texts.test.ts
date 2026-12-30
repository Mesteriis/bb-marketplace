// T1523: новый источник проверки перед пуском без слов для владельца не проходит. Здесь, а не в `src/ui`: перечень
// источников — ядро возможностей, слова — панель, и ни одна сторона другую не импортирует.
import { describe, expect, it } from "vitest";
import { PREFLIGHT_SOURCES } from "../src/core/capabilities/effective/ports.ts";
import { APPLICATION_RU } from "../src/ui/i18n/ru/application.ts";

describe("слова для недостающих источников", () => {
  it("у каждого источника и у изоляции есть непустой текст, лишних текстов нет", () => {
    const worded = Object.entries(APPLICATION_RU).filter(([key]) => key.startsWith("preflight.source."));
    expect(worded.map(([key]) => key.slice("preflight.source.".length)).sort()).toEqual([...Object.keys(PREFLIGHT_SOURCES), "isolation"].sort());
    expect(worded.filter(([, text]) => text.trim() === "")).toEqual([]);
  });
});
