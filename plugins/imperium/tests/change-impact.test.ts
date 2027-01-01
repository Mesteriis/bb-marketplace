import { afterAll, beforeAll, expect, it } from "vitest";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { analyzeImpact, analyzeRequirementsChange, type ImpactBase } from "../src/core/planning/impact.ts";

const core = createRustCore();
beforeAll(() => core.start());
afterAll(() => core.dispose());

const r = (id: string) => ({ id, title: id, check: "Открыть", expected: "Открывается", notes: [], missing: [] });
const card = (key: string, covers: string[], after: string[] = []) =>
  ({ key, title: key, what: "Сделать " + key, covers, after, commands: ["npm test"], role: null, label: null });
const replacement = (key: string, covers: string[], after: string[] = []) => {
  const { role: _role, label: _label, ...result } = card(key, covers, after);
  return result;
};
const base = (plan: ImpactBase["plan"], ids = ["R1", "R2"]): ImpactBase => ({
  text: "Добавь Android, R2 больше не нужно", plan, requirements: ids.map(r), highestRequirement: 2,
  context: { core, roles: ["author"], maxCards: 20, requirements: {
    revision: { taskId: "analysis", round: 1, head: "head", path: "requirements.md", fileHash: "hash" }, ids,
  } },
  facts: [], blocks: [], interfaces: [], historicalKeys: [],
});

it("поправка текста переносит уровень доказательства в новую редакцию", () => {
  const snapshot = { text: "Уточнить поиск", requirements: [{ ...r("R1"), level: "окно" as const }], highestRequirement: 1 };
  expect(analyzeRequirementsChange(snapshot, {
    requirements: [{ kind: "edit", id: "R1", title: "Поиск", check: "Нажать кнопку", expected: "Одна запись", reason: "Уточнение" }],
    positions: [], interfaces: [], scenarios: [],
  })).toMatchObject({
    requirements: [{ id: "R1", title: "Поиск", level: "окно" }],
    changes: [{ after: { id: "R1", level: "окно" } }],
  });
});

it("при пересчёте сохраняет привязку карточки к изменению схемы и проверяет новые ссылки", () => {
  const snapshot = base([{ ...card("a", ["R1"]), schemeChanges: ["block:api"] }], ["R1"]);
  const plan = { ...snapshot, context: { ...snapshot.context, schemeChanges: ["block:api"] } };
  const empty = { requirements: [], positions: [], interfaces: [], scenarios: [] };
  expect(analyzeImpact(plan, empty)).toMatchObject({ ok: true, value: { positions: [
    { key: "a", replacement: { schemeChanges: ["block:api"] } },
  ] } });
  expect(analyzeImpact(plan, { ...empty, positions: [
    { kind: "add", card: { ...replacement("b", ["R1"]), schemeChanges: ["block:unknown"] }, reason: "Новая связь" },
  ] })).toEqual({ ok: false, code: "unknown_scheme_change", key: "b", ids: ["block:unknown"] });
});

it("Android: оставляет четыре попытки, назначает две переделки и одну добавку с R3 и R4", () => {
  const cards = ["a", "b", "c", "d", "e", "f"].map((key, i) => card(key, [i < 4 ? "R1" : "R2"]));
  const snapshot = { ...base(cards), facts: cards.map(({ key }, i) => ({ key, taskId: "task-" + key, round: 1,
    attemptId: "attempt-" + key, merged: i === 4 ? "included" as const : "absent" as const,
    checks: [], conflicts: [], bundles: [], evidence: [],
  })) };
  const proposal = {
    requirements: [
      { kind: "add", title: "Android", check: "Открыть заказ", expected: "Заказ отображается" },
      { kind: "add", title: "Восстановление", check: "Перезапустить Android", expected: "Заказ восстановлен" },
    ],
    positions: [
      { kind: "replace", key: "e", card: replacement("e-2", ["R2", "R3"]), reason: "Интерфейс Android" },
      { kind: "replace", key: "f", card: replacement("f-2", ["R2", "R4"]), reason: "Хранилище Android" },
      { kind: "add", card: replacement("check-android", ["R3", "R4"]), reason: "Проверка Android" },
    ],
    interfaces: [], scenarios: ["Открыть и восстановить заказ"],
  };
  const impact = analyzeImpact(snapshot, proposal);
  expect(impact).toMatchObject({ ok: true, value: {
    counts: { keep: 4, rework: 2, add: 1, remove: 0 },
    requirements: [{ id: "R1" }, { id: "R2" }, { id: "R3", check: "Открыть заказ" },
      { id: "R4", check: "Перезапустить Android" }],
  } });
  if (!impact.ok) throw new Error(impact.code);
  expect(impact.value.positions.filter(row => row.group === "keep").map(row => row.fact?.attemptId))
    .toEqual(["attempt-a", "attempt-b", "attempt-c", "attempt-d"]);
  expect(impact.value.positions.filter(row => row.group === "rework").map(row => row.effect))
    .toEqual(["correct", "replace"]);
  expect(snapshot.plan.map(row => row.key)).toEqual(["a", "b", "c", "d", "e", "f"]);
});

it("после замены a перепроверяет совместимые b и c, сохраняет независимую d", () => {
  const classes = ["a", "b", "c", "d"];
  const snapshot = { ...base([card("a", ["R1"]), card("b", [], ["a"]), card("c", [], ["b"]), card("d", ["R2"])]),
    blocks: [{ from: "b", to: "c" }] };
  const impact = analyzeImpact(snapshot, { requirements: [], positions: [
    { kind: "replace", key: "a", card: replacement("a-2", ["R1"]), reason: "Изменился формат" },
    ...classes.slice(1, 3).map(key => ({ kind: "compatible", key, reason: "Понимает обе версии", checks: ["npm test"] })),
  ], interfaces: [], scenarios: [] });
  if (!impact.ok) throw new Error(impact.code);
  expect(impact.value.positions.map(({ key, group, effect }) => [key, group, effect]))
    .toEqual([["a", "rework", "replace"], ["b", "keep", "retest"], ["c", "keep", "retest"], ["d", "keep", "keep"]]);
  expect(impact.value.plan.map(({ key, after }) => [key, after]))
    .toEqual([["a-2", []], ["b", ["a-2"]], ["c", ["b"]], ["d", []]]);
});

it("явное снятие R2 оставляет R1 на заменяющей карточке", () => {
  const impact = analyzeImpact(base([card("a", ["R1", "R2"])]), {
    requirements: [{ kind: "withdraw", id: "R2", quote: "R2 больше не нужно", reason: "Снято владельцем" }],
    positions: [{ kind: "replace", key: "a", card: replacement("a-2", ["R1"]), reason: "Сохранить R1" }],
    interfaces: [], scenarios: [],
  });
  expect(impact).toMatchObject({ ok: true, value: { requirements: [{ id: "R1" }], plan: [{ key: "a-2", covers: ["R1"] }] } });
});

it("при R1 и R3 отклоняет предложение с потерей покрытия R1", () => {
  expect(analyzeImpact(base([card("a", ["R1"]), card("c", ["R3"])], ["R1", "R3"]), {
    requirements: [], positions: [{ kind: "replace", key: "a", card: replacement("a-2", []), reason: "Доработка" }],
    interfaces: [], scenarios: [],
  })).toEqual({ ok: false, code: "uncovered_requirements", ids: ["R1"] });
});

it("называет компенсацию, если снимаемая работа уже успела влиться", () => {
  const snapshot = { ...base([card("keep", ["R1"]), card("old-search", ["R2"])]), facts: [{
    key: "old-search", taskId: "old-task", round: 1, attemptId: "old-attempt", merged: "included" as const,
    checks: [], conflicts: [], bundles: [], evidence: [],
  }] };
  expect(analyzeImpact(snapshot, { requirements: [{ kind: "withdraw", id: "R2", quote: "R2 больше не нужно", reason: "Снято владельцем" }],
    positions: [{ kind: "remove", key: "old-search", reason: "Убрать прежний поиск" }], interfaces: [], scenarios: [] }))
    .toEqual({ ok: false, code: "compensation_required", ids: ["old-search"] });
});

it.each(["true", ":", "echo не проверяет", "test -f missing || (echo skipped)"])("отклоняет формальную команду %s у изменённого требования", (command) => {
  expect(analyzeImpact(base([card("a", ["R1"]), card("b", ["R2"])]), {
    requirements: [{ kind: "edit", id: "R1", title: "Android", check: "Открыть на Android", expected: "Открыто", reason: "Новый вход" }],
    positions: [{ kind: "replace", key: "a", card: { ...replacement("android", ["R1"]), commands: [command] }, reason: "Android" }],
    interfaces: [], scenarios: [],
  })).toEqual({ ok: false, code: "meaningful_checks_required", ids: ["R1"] });
});

it("пустая перепроверка изменённого требования не засчитывается", () => {
  expect(analyzeImpact(base([card("a", ["R1"]), card("b", ["R2"])]), {
    requirements: [{ kind: "edit", id: "R1", title: "Android", check: "Открыть на Android", expected: "Открыто", reason: "Новый вход" }],
    positions: [{ kind: "compatible", key: "a", checks: [], reason: "Существующий код совместим" }],
    interfaces: [], scenarios: [],
  })).toEqual({ ok: false, code: "meaningful_checks_required", ids: ["R1"] });
});

const merged = (covers: string[], into: unknown = "ab") => ({ requirements: [], interfaces: [], scenarios: [], positions: [
  { kind: "replace", key: "a", card: replacement("ab", covers), reason: "Однотипные экраны" },
  { kind: "remove", key: "b", into, reason: "Вошла в ab" },
] });

it("объединяет две карточки в одну и переводит на неё зависимую без повтора связи", () => {
  const impact = analyzeImpact(base([card("a", ["R1"]), card("b", ["R2"]), card("c", ["R1"], ["a", "b"])]), {
    ...merged(["R1", "R2"]), positions: [...merged(["R1", "R2"]).positions, { kind: "compatible", key: "c", reason: "Вход прежний", checks: ["npm test"] }],
  });
  expect(impact).toMatchObject({ ok: true, value: {
    counts: { keep: 1, rework: 1, add: 0, remove: 1 },
    positions: [{ key: "a", effect: "replace", nextKey: "ab" }, { key: "b", effect: "remove", nextKey: "ab" }, { key: "c", effect: "retest" }],
  } });
  if (!impact.ok) throw new Error(impact.code);
  expect(impact.value.plan.map(({ key, after }) => ({ key, after }))).toEqual([{ key: "ab", after: [] }, { key: "c", after: ["ab"] }]);
});

it.each([
  ["теряет требование, хотя его держит другая карточка", ["R1"], "ab"],
  ["ведёт в прежнюю карточку", ["R1", "R2"], "c"],
  ["ведёт в неизвестную карточку", ["R1", "R2"], "нет"],
])("не объединяет, если слияние %s", (_name, covers, into) => {
  expect(analyzeImpact(base([card("a", ["R1"]), card("b", ["R2"]), card("c", ["R2"])]), merged(covers, into))).toMatchObject({ ok: false, code: "invalid_proposal" });
});

it("уже влитую карточку в новую не объединяет", () => {
  const snapshot = { ...base([card("a", ["R1"]), card("b", ["R2"])]), facts: [{ key: "b", taskId: "t", round: 1, attemptId: "x", merged: "included" as const,
    checks: [], conflicts: [], bundles: [], evidence: [] }] };
  expect(analyzeImpact(snapshot, merged(["R1", "R2"]))).toMatchObject({ ok: false, code: "compensation_required" });
});

it("объединённая карточка ждёт тех, кого ждали обе прежние", () => {
  const impact = analyzeImpact(base([card("pre", ["R1"]), card("a", ["R1"]), card("b", ["R2"], ["pre", "a"])]), merged(["R1", "R2"]));
  expect(impact).toMatchObject({ ok: true, value: { plan: [{ key: "pre" }, { key: "ab", after: ["pre"] }] } });
});

it("объединение не принимает пустую проверку и потерю требования заменяемой карточки", () => {
  const plan = base([card("a", ["R1"]), card("b", ["R2"]), card("c", ["R1"])]);
  const empty = merged(["R1", "R2"]);
  expect(analyzeImpact(plan, { ...empty, positions: [{ kind: "replace", key: "a", card: { ...replacement("ab", ["R1", "R2"]), commands: ["true"] }, reason: "x" }, empty.positions[1]] }))
    .toEqual({ ok: false, code: "meaningful_checks_required", ids: ["ab"] });
  expect(analyzeImpact(plan, merged(["R2"]))).toEqual({ ok: false, code: "invalid_proposal", ids: ["a"] });
});

it("карточка, которая сама назвала себя зависимостью, отклоняется", () => {
  const own = (into: boolean) => ({ requirements: [], interfaces: [], scenarios: [], positions: [
    { kind: "replace", key: "a", card: replacement("ab", ["R1", "R2"], ["ab"]), reason: "x" }, ...(into ? [{ kind: "remove", key: "b", into: "ab", reason: "y" }] : []),
  ] });
  expect(analyzeImpact(base([card("a", ["R1"]), card("b", ["R2"])]), own(false)).ok).toBe(false);
  expect(analyzeImpact(base([card("a", ["R1"]), card("b", ["R2"])]), own(true)).ok).toBe(false);
});
