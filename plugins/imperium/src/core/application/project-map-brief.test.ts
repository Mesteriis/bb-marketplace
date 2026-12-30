import { expect, it } from "vitest";
import { mapBrief } from "./project-map-brief.ts";
import { size } from "../domain/utf8-size.ts";
import type { SavedProjectMap } from "../storage/project-map.ts";

const map: SavedProjectMap = {
  commit: "1234567890123456789012345678901234567890", bindingId: "binding", sourceKey: null, createdAt: 1, incomplete: false, stale: new Set(["search"]),
  map: {
    overview: "Архив документов", howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [],
    parts: [
      { key: "search", title: "Поиск", purpose: "Индексирует документы", paths: ["src/search/index.ts"], mainFiles: ["src/search/index.ts"], dependsOn: [], tests: [] },
      { key: "ui", title: "Окно", purpose: "Показывает карточки", paths: ["src/view/window.ts"], mainFiles: [], dependsOn: [], tests: [] },
    ],
  },
};

it.each(["imperium-analyst", "imperium-architect", "imperium-lead"])("%s получает общий раздел и отбор по путям и словам", role => {
  const match = mapBrief(map, { role, paths: [], text: "Ускорить поиск" });
  expect(match).toContain("Архив документов");
  expect(match).toContain("Поиск · устарела");
  expect(match).toContain("src/search/index.ts");
  expect(match).not.toContain("Показывает карточки");
  expect(mapBrief(map, { role, paths: ["src/view"], text: "" })).toContain("Показывает карточки");
  const fallback = mapBrief(map, { role, paths: [], text: "Наблюдаемость" });
  expect(fallback).toContain("Индексирует документы");
  expect(fallback).toContain("Показывает карточки");
  expect(fallback).not.toContain("src/search/index.ts");
});

it("исполнителю нужны собственные пути, проверяющие и знакомство справку не получают", () => {
  const spec = { paths: ["src/view/window.ts"], text: "Поиск" };
  const exec = mapBrief(map, { ...spec, role: "imperium-developer" });
  expect(exec).toContain("Показывает карточки");
  expect(exec).not.toContain("Архив документов");
  expect(exec).not.toContain("Индексирует документы");
  for (const role of ["imperium-reviewer", "imperium-tester", "imperium-opponent", "imperium-introduction"]) {
    expect(mapBrief(map, { ...spec, role })).toBeUndefined();
  }
  expect(mapBrief(undefined, { ...spec, role: "imperium-lead" })).toBeUndefined();
});

it("сохраняет порядок и целые части у порога UTF-8", () => {
  const base = { ...map, stale: new Set<string>(), map: { ...map.map, parts: [
    { ...map.map.parts[0]!, title: "Часть", purpose: "я".repeat(4037) + "ж", mainFiles: [] },
  ] } };
  const input = { role: "imperium-developer", paths: ["src/search/index.ts"], text: "" };
  const fits = mapBrief(base, input);
  expect(fits).toContain("При расхождении верь коду");
  expect(size(fits!)).toBe(8192);
  const larger = { ...base, map: { ...base.map, parts: [{ ...base.map.parts[0]!, purpose: base.map.parts[0]!.purpose + "!" }] } };
  expect(mapBrief(larger, input)).not.toContain("Часть");
});

it("добавляет только связи выбранной части, помещающиеся в прежний предел", () => {
  const input = { role: "imperium-developer", paths: ["src/view"], text: "" };
  const expected = "При расхождении верь коду.\nКоммит: 1234567890123456789012345678901234567890 · есть устаревшие части\n\nОкно\nПоказывает карточки";
  expect(mapBrief(map, input)).toBe(expected);
  const links = [{ from: "ui", to: "search", count: 2, sample: [] }];
  expect(mapBrief(map, input, links)).toBe(expected + "\nСвязь из кода: Окно → Поиск (2)");
  const wide = { ...map, map: { ...map.map, parts: [{ ...map.map.parts[0]!, title: "Я".repeat(600) }, map.map.parts[1]!] } };
  expect(mapBrief(wide, input, links)).toBe(expected);
  const atLimit = { ...map, stale: new Set<string>(), map: { ...map.map, parts: [
    { ...map.map.parts[0]!, title: "Часть", purpose: "я".repeat(4037) + "ж", mainFiles: [] }, map.map.parts[1]!,
  ] } };
  const focus = { ...input, paths: ["src/search"] };
  expect(size(mapBrief(atLimit, focus, [{ from: "search", to: "ui", count: 2, sample: [] }])!)).toBe(8192);
  expect(mapBrief(atLimit, focus, [{ from: "search", to: "ui", count: 2, sample: [] }])).not.toContain("Связь из кода");
});

it("помечает связь из устаревшего графа коротким коммитом", () => {
  const focus = { role: "imperium-developer", paths: ["src/view"], text: "" };
  expect(mapBrief(map, focus, [{
    from: "ui", to: "search", count: 2, sample: [], graphCommit: "0123456789abcdef",
  }])).toContain("Связь из кода по коммиту 0123456: Окно → Поиск (2)");
});
