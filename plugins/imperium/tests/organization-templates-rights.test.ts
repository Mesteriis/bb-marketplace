// P6A-02: проверки начальных данных на диске и сверка с шаблонами прав. Здесь, а не в `src/core`: тесту нужны файлы и
// модуль `application`, который `organization` не импортирует (ADR-0001).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEPARTMENTS, DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { loadOrganizationTemplates } from "../src/core/organization/templates/templates.ts";

const DIR = fileURLToPath(new URL("../src/core/organization/templates/", import.meta.url));
const read = (file: string): string => readFileSync(join(DIR, file), "utf8");
type Raw = Record<string, unknown>;
const departments = (): Raw[] => JSON.parse(read("departments.json")) as Raw[];
const assassinorum = (): Raw => JSON.parse(read("assassinorum.json")) as Raw;
const NAMES = ["assignment", "result", "handoff", "report", "review"];
/** Разобранные файлы текстов, как их отдаст вызывающий загрузчика. */
const fileOf = (name: string): { text: string } => JSON.parse(read(`prompts/${name}.ru.json`)) as { text: string };
const files = () => Object.fromEntries(NAMES.map((n) => [n, fileOf(n)]));
const textOf = (name: string): string => fileOf(name).text;

const MODEL = { provider_id: "anthropic", model_id: "claude-sonnet-5-5" };
const load = (rows: Raw[] = departments(), model: object = MODEL) =>
  loadOrganizationTemplates({ departments: rows, assassinorum: assassinorum(), texts: files(), model });

const EIGHT = ["hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum"];
const REFS = { assignment: "assignment", result: "result", handoff: "handoff", report: "report", review: "review" };
const row = (id: string, name: string, member = id) => ({ id, name, members: [member], language: "ru-RU", templates: REFS });

describe("начальные данные на диске", () => {
  it("(1) восемь ведомств по коду, assassinorum присутствует", () => {
    expect(departments().map((r) => r.id)).toEqual(EIGHT);
    expect([...DEPARTMENTS]).toEqual(EIGHT);
  });

  it("departments.json: названия по словарю, по одному профилю, только пять полей", () => {
    expect(departments()).toEqual([
      row("hq", "Штаб"),
      row("administratum", "Аналитики"),
      row("free_traders", "Исследователи"),
      row("mechanicus", "Инженеры"),
      row("inquisition", "Качество"),
      row("commissariat", "Процесс"),
      row("munitorum", "Ресурсы и поставка"),
      row("assassinorum", "Точечное устранение дефектов", "assassinorum-specialist"),
    ]);
  });

  it("assassinorum.json: данные шаблона §1 без прав, модели и области записи", () => {
    expect(assassinorum()).toEqual({
      slug: "assassinorum-specialist",
      department: "assassinorum",
      kind: "assassin_specialist",
      skills: { mandatory: [{ name: "debugging", source: { kind: "imperium_bundled" } }] },
      mcp: { grants: [] },
    });
  });

  it("в обоих JSON нет ни ключей прав, ни ключей модели", () => {
    const keys = (value: unknown): string[] =>
      value !== null && typeof value === "object"
        ? Object.entries(value).flatMap(([k, v]) => [...(Array.isArray(value) ? [] : [k]), ...keys(v)])
        : [];
    const all = [...keys(departments()), ...keys(assassinorum())];
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((k) => /permission|^base$|denied|^allow$|^deny$|authority|invariant|right|grant_expand|model|provider/i.test(k))).toEqual([]);
  });

  it("настоящие файлы проходят загрузчик: восемь профилей, тексты из пяти файлов", () => {
    const r = load();
    if (!r.ok) throw new Error(r.code);
    expect(r.value.profiles.map((p) => p.id)).toEqual([
      "hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum-specialist",
    ]);
    expect(r.value.texts).toEqual(Object.fromEntries(NAMES.map((n) => [n, textOf(n)])));
    expect(readdirSync(join(DIR, "prompts")).sort()).toEqual([
      "assignment.ru.json", "handoff.ru.json", "report.ru.json", "result.ru.json", "review.ru.json",
    ]);
  });

  it.each(NAMES)("файл %s — объект ровно с одним полем text", (name) => {
    expect(Object.keys(fileOf(name))).toEqual(["text"]);
  });

  it("R29-11: модель assassinorum — от вызывающего и не зависит от названия ведомства", () => {
    const other = { provider_id: "anthropic", model_id: "claude-opus-5-6" };
    const renamed = departments().map((r) => (r.id === "assassinorum" ? { ...r, name: "Другое название" } : r));
    for (const [rows, model] of [[departments(), MODEL], [departments(), other], [renamed, other]] as const) {
      const r = load([...rows], model);
      expect(r.ok && r.value.profiles[7]?.model).toBe(model);
    }
  });
});

describe("(2) права Ассасинорум (A82) — из DEPARTMENT_TEMPLATES", () => {
  it.each(["root", "secret.read", "audit.disable", "criteria.weaken"])("в base нет %s", (action) => {
    expect(DEPARTMENT_TEMPLATES.assassinorum.base as readonly string[]).not.toContain(action);
  });

  it.each(["secret.read", "criteria.weaken"])("в denied есть %s", (action) => {
    expect(DEPARTMENT_TEMPLATES.assassinorum.denied as readonly string[]).toContain(action);
  });
});

/** Заголовки Markdown (ATX, подчёркнутые) и HTML. */
const headings = (text: string): string[] => [
  ...[...text.matchAll(/^ {0,3}#{1,6}[ \t]+(.*?)[ \t#]*$/gm)].map((m) => m[1] as string),
  ...[...text.matchAll(/^(.+)\n {0,3}(?:=+|-{2,})[ \t]*$/gm)].map((m) => (m[1] as string).trim()),
  ...[...text.matchAll(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/gis)].map((m) => (m[1] as string).trim()),
];

describe("(3) тексты поручений и отчётов — русские", () => {
  const OWN: [string, string][] = [
    ["assignment", "Критерии"], ["result", "Доказательства"], ["handoff", "Следующий шаг"], ["report", "Причина вмешательства"], ["review", "Вердикт"],
  ];
  it.each(OWN)("%s: «Задача», «Ограничения» и «%s»", (name, own) => {
    const found = headings(textOf(name));
    expect(found).toEqual(expect.arrayContaining(["Задача", "Ограничения", own]));
  });

  it.each(NAMES)("%s: нет служебных заголовков Task, Constraints, Result, Verdict", (name) => {
    const text = textOf(name);
    expect(text.length).toBeGreaterThan(0);
    expect(headings(text).filter((h) => /\b(task|constraints|result|verdict)\b/i.test(h))).toEqual([]);
    expect(text).not.toMatch(/^\W*(task|constraints|result|verdict)\s*:/im);
  });
});

describe("(4) язык штатных шаблонов — только ru-RU", () => {
  it("строка с en-US → language_not_ru", () => {
    expect(load(departments().map((r, i) => (i === 2 ? { ...r, language: "en-US" } : r)))).toEqual({ ok: false, code: "language_not_ru" });
  });
});

describe("(5) нет чужих ассетов", () => {
  it.each(NAMES)("%s: нет изображений ни в разметке Markdown, ни в HTML", (name) => {
    const text = textOf(name);
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/!\[|<\s*(img|image|picture|source|svg|object|embed|iframe)\b|url\s*\(|\.(png|jpe?g|gif|webp|svg)\b/i);
  });
});
