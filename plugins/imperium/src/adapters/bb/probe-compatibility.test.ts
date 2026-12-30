import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SURFACES } from "../../core/capabilities/adapter-capability.ts";

const doc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/compatibility.md"), "utf8");

/** Таблица под заголовком раздела: строки как массивы ячеек (без разделителя). */
function table(heading: string): string[][] {
  const start = doc.indexOf(`## ${heading}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = doc.slice(start + heading.length + 3);
  const end = rest.indexOf("\n## ");
  const section = end === -1 ? rest : rest.slice(0, end);
  return section
    .split("\n")
    .filter((l) => l.startsWith("|"))
    .map((l) => l.slice(1, -1).split("|").map((c) => c.trim()))
    .filter((cells) => !cells.every((c) => /^-+$/.test(c)));
}

// Литералы вручную из ADR-0004 §3.3 (что запускалось на стенде T009) и §3: не вычисляются из кода.
// ADR-0004 §3 и карточка P3C-05: [П] только по пройденному контрактному тесту на стенде; таких запусков ещё не было (R-08 T221). Наблюдения T009 — в «Основании».
const VERIFIED_BY_RUN: string[] = [];
const DECLARED = ["U1"];
const SURFACE_ORDER = [
  "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12", "B13", "B14", "B15", "B16", "B17", "B18", "B19", "B20", "B21", "B22",
  "U1", "U1a", "U2", "U3", "U4", "U5", "U6",
];
const TESTS_LITERAL: Record<string, string> = {
  B1: "A-1, A-2", B2: "A-3", B3: "A-2", B4: "A-5", B5: "A-4", B6: "H-1", B7: "M-1, B-1", B8: "—", B9: "D-1", B10: "S-1", B11: "N-1",
  B12: "R-1", B13: "C-1", B14: "TL-1", B15: "G-1", B16: "H-2", B17: "H-2", B18: "P-1", B19: "—", B20: "—", B21: "ASR-T2", B22: "P-2",
  U1: "U-1", U1a: "U-6", U2: "U-2", U3: "U-3", U4: "U-4", U5: "R-1", U6: "U-5",
};

/** Строки таблицы с уровнем «проверено запуском» без ссылки на пройденный контрактный тест: `контрактный тест <ID> пройден на стенде` в «Основании». */
function unprovenClaims(rows: string[][]): string[] {
  return rows
    .filter((r) => r[2] === "проверено запуском")
    .filter((r) => !/контрактный тест \S+ пройден на стенде/.test(r[4] ?? ""))
    .map((r) => r[0] ?? "");
}

describe("правило «проверено запуском» (R-08)", () => {
  it("строка без ссылки на пройденный контрактный тест нарушает правило; со ссылкой — нет", () => {
    expect(unprovenClaims([["B1", "x", "проверено запуском", "A-1", "наблюдение T009: тред создан"]])).toEqual(["B1"]);
    expect(unprovenClaims([["B1", "x", "проверено запуском", "A-1", ""]])).toEqual(["B1"]);
    expect(unprovenClaims([["B1", "x", "проверено запуском", "A-1", "контрактный тест A-1 пройден на стенде"]])).toEqual([]);
    expect(unprovenClaims([["B2", "x", "найдено в коде", "A-3", "наблюдение T009"]])).toEqual([]);
  });
  it("в docs/compatibility.md нет «проверено запуском» без такой ссылки", () => {
    expect(unprovenClaims(table("Поверхности").slice(1))).toEqual([]);
  });
  it("наблюдения T009 в «Основании» названы наблюдениями, а не контрактным тестом", () => {
    const rows = table("Поверхности").slice(1);
    for (const id of ["B1", "B7", "B9", "B11", "B13", "B14", "B15"]) expect(rows.find((r) => r[0] === id)?.[4], id).toMatch(/^наблюдение T009/);
  });
});

describe("docs/compatibility.md", () => {
  const rows = table("Поверхности").slice(1);

  it("перечисляет B1–B22 и U1–U6 в порядке ADR-0004 §3", () => {
    expect(rows.map((r) => r[0])).toEqual(SURFACE_ORDER);
  });
  it("колонка «Тест» равна ADR-0004 §3 и каталогу ядра", () => {
    expect(Object.fromEntries(rows.map((r) => [r[0], r[3]]))).toEqual(TESTS_LITERAL);
    for (const s of SURFACES) expect(rows.find((r) => r[0] === s.id)?.[3]).toBe(s.tests.length > 0 ? s.tests.join(", ") : "—");
  });
  it("(5) «проверено запуском» только у поверхностей, запущенных на стенде T009; остальные — «найдено в коде» (U1 — «заявлено»)", () => {
    const levelOf = (id: string) => rows.find((r) => r[0] === id)?.[2];
    expect(rows.filter((r) => r[2] === "проверено запуском").map((r) => r[0])).toEqual(VERIFIED_BY_RUN);
    expect(rows.filter((r) => r[2] === "заявлено").map((r) => r[0])).toEqual(DECLARED);
    for (const id of SURFACE_ORDER) {
      if (VERIFIED_BY_RUN.includes(id) || DECLARED.includes(id)) continue;
      expect(levelOf(id)).toBe("найдено в коде");
    }
  });
  it("уровень «заявлено» совпадает с каталогом ядра", () => {
    expect(SURFACES.filter((s) => s.level === "declared").map((s) => s.id)).toEqual(DECLARED);
  });
  it("у каждой строки есть основание", () => {
    for (const r of rows) expect(r[4]?.length ?? 0).toBeGreaterThan(0);
  });
});

describe("docs/compatibility.md: tool_identity по провайдерам (ADR-0004 §3.4)", () => {
  const rows = table("Идентичность вызова tool по провайдерам");
  it("колонка tool_identity: claude-code и codex — attested; acp-* и pi — claimed", () => {
    expect(rows[0]?.slice(0, 2)).toEqual(["провайдер", "tool_identity"]);
    expect(rows.slice(1).map((r) => [r[0], r[1]])).toEqual([
      ["`claude-code`", "`attested`"], ["`acp-*`", "`claimed`"], ["`codex`", "`attested`"], ["`pi`", "`claimed`"],
    ]);
  });
  it("claude-code — по коду, ASR-T9 не проведён", () => {
    expect(rows[1]?.[2]).toBe("по коду; `ADR11:ASR-T9` не проведён");
  });
});

describe("docs/compatibility.md: источник контракта и строка стенда", () => {
  it("тег и commit", () => {
    expect(doc).toContain("`desktop-v0.52.0`");
    expect(doc).toContain("d7a3c5d715c00f32decdbaf309e9b74e1ae89de7");
  });
  it("единственная строка стенда — local-bb-1: BB 0.52.0, SDK 0.6.255", () => {
    const rows = table("Строки стенда").slice(1);
    expect(rows.map((r) => r.slice(0, 3))).toEqual([["local-bb-1", "0.52.0", "0.6.255"]]);
  });
  it("R-10: за B10 отвечает P3C-04, за B17 — P3C-08; null не блокирует и не читается как «доступно»", () => {
    expect(doc).toContain("за B10 отвечает P3C-04, за B17 — P3C-08");
    expect(doc).toContain("`null` не блокирует функцию и не читается как «доступно»");
  });
  it("шкала уровней содержит четыре значения", () => {
    expect(table("Уровни достоверности").slice(1).map((r) => r[0])).toEqual(["проверено запуском", "найдено в коде", "заявлено", "нет"]);
  });
  it("R-07: результат зонда описан как возвращаемое значение; несуществующая таблица adapter_capability не называется", () => {
    const start = doc.indexOf("## Что зонд проверяет сам");
    const section = doc.slice(start);
    expect(section).toContain("возвращается значением и никуда не сохраняется");
    expect(section).not.toContain("adapter_capability");
  });
});
