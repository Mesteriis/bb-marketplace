// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Board } from "../../src/ui/pipeline/board.tsx";
import { boardStage } from "../../src/ui/pipeline/card-stage.ts";
import type { Snapshot } from "../../src/ui/pipeline/port.ts";

it("режим наблюдения показывает синтаксис как замечание, а другие языки называет в отчёте", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "unmeasured", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      status: "unmeasured", unmeasuredFiles: 2, mode: "observe", policy: "pipeline", findings: [], measured: [],
      syntaxErrors: ["src/form.ts"],
      unmeasured: [{ language: "other", metric: "complexity", reason: "unsupported_language", files: 1 }],
    },
  } satisfies Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(host.querySelector("summary span")?.textContent).toBe("Замечания · 1");
    const details = Array.from(host.querySelectorAll("details p"), (node) => node.textContent);
    expect(details).toEqual([
      "Замечание: src/form.ts — Не удалось разобрать файл",
      "Другие языки · Сложность — Язык не поддерживается · Файлов: 1",
    ]);
  } finally { await act(async () => root.unmount()); }
});

it("неполный шаг называет причину и единственный файл, даже когда пропущены две метрики", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "unmeasured", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      status: "unmeasured", unmeasuredFiles: 1, mode: "no-regression", policy: "pipeline", findings: [], measured: [],
      unmeasured: [
        { language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 },
        { language: "rust", metric: "function_lines", reason: "unsupported_language", files: 1 },
      ],
    },
  } as unknown as Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(host.querySelector("summary")?.textContent).toBe("Качество не измерено: 1 файл");
    expect(host.querySelector("details p")?.textContent).toBe("Rust · Сложность — Язык не поддерживается · Файлов: 1");
  } finally { await act(async () => root.unmount()); }
});

it("качество в проверках, пропуск измерения не назван успешной проверкой",async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const data={run:{runId:"r",state:"running"},stages:[],cards:[{cardId:"c",title:"API",no:1,state:"quality",round:2,
    after:[],blocks:[],returns:{used:1,limit:3},steps:[{kind:"quality",state:"pass",round:1,quality:{
      mode:"no-regression",policy:"pipeline",measured:[],unmeasured:[
        {language:"go",metric:"complexity",reason:"tool_missing",files:2},
        {language:"python",metric:"complexity",reason:"tool_version",files:1},
      ],
      findings:[{id:"a",path:"api.ts",line:8,metric:"complexity",symbol:"parse",value:16,limit:10,base:13,kind:"waived"}]
    }}]}]} as unknown as Snapshot;
  try {
    expect(boardStage(data.cards[0])).toBe("commands");
    await act(async()=>root.render(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}/>));
    expect(host.querySelector(".ip-card")?.textContent).toContain("Качество кода");
    await act(async()=>host.querySelector<HTMLButtonElement>(".ip-card>button")!.click());
    const report=host.querySelector("dialog")!.textContent!;
    for(const text of ["api.ts:8 — 16 при пределе 10","parse","было 13","Принято с замечанием","Не измерено","Go","Инструмент не найден",
      "Python","Файл не разобран: в нём ошибка или нужна более новая версия инструмента"]) expect(report).toContain(text);
    expect(report).not.toMatch(/tool_missing|tool_version|waived|Пройдено|Успешно|Нарушения · 0|Было и раньше · 0/);
  } finally {await act(async()=>root.unmount());host.remove();}
});

it("пределы включают границы, пустое поле выключает метрику", async()=>{
  const {invalidQuality, toggleQuality, qualityPayload}=await import("../../src/ui/pipelines/quality.ts");
  const checks=toggleQuality([{kind:"commands"},{kind:"commands"}],true);
  expect(checks.map(s=>s.kind)).toEqual(["commands","quality","commands"]);
  const step=checks[1];
  if(step.kind!=="quality")throw Error();
  for(const [key,min,max] of [["complexity",1,100],["functionLines",10,2000],["fileLines",50,20000]] as const) {
    for(const n of [min,max,null])expect(invalidQuality({...step,limits:{...step.limits,[key]:n}})).toBe(false);
    for(const n of [min-1,max+1,min+.5])expect(invalidQuality({...step,limits:{...step.limits,[key]:n}})).toBe(true);
  }
  expect(invalidQuality({...step,byLanguage:{python:{complexity:101}}})).toBe(true);
  expect(qualityPayload({...step,mode:"observe",limits:{complexity:null,functionLines:null,fileLines:null},
    byLanguage:{python:{complexity:8}}})).toEqual({kind:"quality",mode:"observe",
    limits:{complexity:null,function_lines:null,file_lines:null},by_language:{python:{complexity:8}}});
});

it.each([
  ["unsupported_language", "Язык не поддерживается"],
  ["tool_missing", "Инструмент не найден"],
  ["tool_version", "Файл не разобран: в нём ошибка или нужна более новая версия инструмента"],
  ["timeout", "Время проверки истекло"],
  ["parse_error", "Не удалось разобрать файл"],
  ["no_copy", "Нет рабочей копии"],
  ["deps_missing", "Не хватает зависимостей"],
  ["too_large", "Слишком большой файл"],
  ["too_many", "Слишком много файлов"],
  ["import_targets_limit", "Слишком много данных о целях импортов. Укажите точное написание путей или разбейте правку на карточки"],
  ["binary", "Двоичный файл"],
  ["symlink", "Символическая ссылка"],
  ["generated", "Сгенерированный код"],
  ["vendored", "Сторонний код"],
  ["excluded", "Исключён из проверки"],
  ["policy_invalid", "Ошибка в правилах репозитория"],
  ["future_reason", "Причина не уточнена"],
  ["constructor", "Причина не уточнена"],
])("причина пропуска измерения %s показана словами", async (reason, expected) => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "pass", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      mode: "observe", policy: "pipeline", findings: [], measured: [],
      unmeasured: [{ language: "python", metric: "complexity", reason, files: 1 }],
    },
  } as Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step}/>));
    expect(host.querySelector("details p")?.textContent).toBe("Python · Сложность — " + expected + " · Файлов: 1");
  } finally { await act(async () => root.unmount()); }
});

it("шаг показывает русскую причину с путём, ключом и локалью перевода", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "fail", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      mode: "no-regression", policy: "repository", measured: [], unmeasured: [],
      findings: [{ id: "missing", path: "i18n/ru.json", symbol: "menu.save", metric: "i18n", line: 0,
        value: 1, limit: 0, base: null, kind: "new", translation: { locale: "ru", rule: "i18n_missing_key" } }],
    },
  } as unknown as Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(host.querySelector("details code")?.textContent).toBe("i18n/ru.json — menu.save (ru): нет перевода");
    expect(host.textContent).toContain("Новое нарушение");
  } finally { await act(async () => root.unmount()); }
});

it("ограничивает показ 50 находками, остальные считает по полному отчёту", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "fail", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      mode: "no-regression", policy: "repository", measured: [], unmeasured: [], findingsTotal: 4000,
      findings: [...Array.from({ length: 497 }, (_, i) => ({
        id: String(i), path: "i18n/ru.json", symbol: `menu.key${i}`, metric: "i18n", line: 0,
        value: 1, limit: 0, base: null, kind: "new", translation: { locale: "ru", rule: "i18n_missing_key" },
      })),
      { id: "static", path: "src/core.ts", metric: "complexity", line: 9, value: 5, limit: 3, base: null, kind: "new" },
      { id: "layer", path: "src/core.ts", metric: "layers", line: 8, value: 1, limit: 0, base: null, kind: "new",
        layer: { from: "core", to: "host", target: "node:fs", typeOnly: false } },
      { id: "time", path: ".bb/imperium-quality.json", metric: "performance", line: 0, value: 0, limit: 0, base: null, kind: "remark",
        performance: { scenario: "Сборка", rule: "perf_noisy" } }],
    },
  } as unknown as Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(host.querySelectorAll("details code")).toHaveLength(50);
    expect(host.textContent).toContain("Ещё находок: 3950");
    expect(host.textContent).toContain("src/core.ts:9");
    expect(host.textContent).toContain("core → host: node:fs");
    expect(host.textContent).toContain("Сборка — Недостоверно: слишком большой разброс");
  } finally { await act(async () => root.unmount()); }
});

it("в отчёте качества видны значения обеих сторон и причина недостоверности", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "pass", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      mode: "observe", policy: "repository", measured: [], unmeasured: [],
      performance: [{ scenario: "Разбор", metric: "time", p95Us: 150_000, baseP95Us: 100_000, errors: 1, total: 25, baseErrors: 0, baseTotal: 25 }],
      findings: [{ id: "сборка", path: ".bb/imperium-quality.json", symbol: "Сборка", line: 0, metric: "performance",
        value: 0, limit: 0, base: null, kind: "remark", performance: { scenario: "Сборка", rule: "perf_noisy" } }],
    },
  } satisfies Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(host.querySelector("details p")?.textContent).toBe("Разбор · p95 150 мс, база 100 мс, ошибок 1/25, на базе 0/25");
    expect(host.querySelector("details code")?.textContent).toBe("Сборка — Недостоверно: слишком большой разброс");
    expect(host.querySelector("details")?.open).toBe(false);
  } finally { await act(async () => root.unmount()); }
});

it("показывает оба конца импорта, строку, тип и ограничение замера", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "pass", round: 1, startedAt: 1, endedAt: 2, text: null,
    quality: {
      mode: "observe", policy: "repository", measured: [], unmeasuredFiles: 0,
      unmeasured: [{ language: "other", metric: "layers", reason: "architecture_transitive_not_checked", files: 1 }],
      findings: [{ id: "edge", path: "src/core/a.ts", line: 4, metric: "layers", symbol: "node:fs",
        value: 1, limit: 0, base: null, kind: "remark", layer: { from: "core", to: "host", target: "node:fs", typeOnly: true } }],
    },
  } satisfies Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(host.querySelector("details code")?.textContent).toBe("src/core/a.ts:4 — core → host: node:fs (только типы)");
    expect(host.textContent).toContain("Замечания · 1");
    expect(host.querySelector("details p")?.textContent).toBe("Ограничения замера · транзитивные цепочки не проверяются");
    expect(host.querySelector("summary")?.textContent).toBe("Замечания · 1");
  } finally { await act(async () => root.unmount()); }
});

it("в окне одна строка пропусков с общим числом и пятью путями", async () => {
  const { QualityReport } = await import("../../src/ui/pipeline/quality-report.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const step = {
    kind: "quality", state: "unmeasured", round: 1, startedAt: 1, endedAt: null, text: null,
    quality: {
      status: "unmeasured", unmeasuredFiles: 1800, mode: "no-regression", policy: "repository", findings: [], measured: [],
      unmeasuredExamples: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"],
      unmeasured: [{ language: "other", metric: "layers", reason: "too_many", files: 1800 }],
    },
  } as Snapshot["cards"][number]["steps"][number];
  try {
    await act(async () => root.render(<QualityReport step={step} />));
    expect(Array.from(host.querySelectorAll("details p"), (p) => p.textContent)).toEqual([
      "Не измерено · 1800: a.ts, b.ts, c.ts, d.ts, e.ts · Слишком много файлов",
    ]);
  } finally { await act(async () => root.unmount()); }
});
