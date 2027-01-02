// К1 (T1575): что допускает версия конвейера. Коды отказов и форма `{ stage_key, field, code }` — из contract.md.
import { describe, expect, it } from "vitest";
import { checkDefinition, type Known } from "./definition.ts";

const sonnet = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const opus = { provider_id: "claude-code", model_id: "claude-opus-5-6" };
const work = {
  key: "s-work", title: "Работа", kind: "agent", roles: [{ role: "r-author", model: sonnet }], permissionMode: "full",
  parallel: 1, verify: [{ kind: "agent", role: "r-check", model: opus }], waitOwner: false, returns: 3, cardMinutes: 60,
};
const plan = { ...work, key: "s-plan", title: "План", kind: "plan", produces: "docs/{run}/plan.json" };
const fanout = { ...work, key: "s-fan", title: "Исполнение", kind: "fanout", parallel: 5, verify: [{ kind: "commands" }] };
const owner = { key: "s-end", title: "Итог", kind: "owner", produces: "docs/{run}/RESULT.md" };
const limits = { cards: 40, runHours: 12 };
const definition = (stages: readonly unknown[], over: Record<string, unknown> = {}) => ({ stages, limits, ...over });
/** Одна стадия работы и владелец: годная основа для проверки поля стадии. */
const single = (over: Record<string, unknown>) => definition([{ ...work, ...over }, owner]);
const issues = (value: unknown, known?: Known) => {
  const checked = checkDefinition(value, known);
  return checked.ok ? [] : checked.issues.map((found) => [found.stage_key, found.field, found.code]);
};

describe("версия конвейера", () => {
  it("в исследовании разрешён ровно один спор на версию", () => {
    const first = { ...work, verify: [], roles: [{ role: "imperium-opponent", model: sonnet }] };
    expect(issues(definition([first, { ...first, key: "s-second" }, { ...owner, decision: "new-project" }]))).toEqual([
      ["s-second", "roles", "opponent_duplicate"],
    ]);
  });

  it("опросу нужен файл, чтобы владелец мог ответить", () => {
    const survey = { ...work, verify: [], roles: [{ role: "imperium-staff", model: sonnet }], waitOwner: true };
    expect(issues(definition([survey, { ...owner, decision: "new-project" }]))).toEqual([
      ["s-work", "produces", "produces_invalid"],
    ]);
    expect(issues(definition([survey, owner]))).toEqual([]);
  });

  it("годная отдаётся как есть", () => {
    const value = definition([work, plan, fanout, owner]);
    expect(checkDefinition(value)).toEqual({ ok: true, definition: value });
  });

  it("приёмка сохраняет роль и пределы живой проверки и проверяет каталог", () => {
    const live = { role: "r-live", model: opus, returns: 2, cardMinutes: 30 };
    const value = definition([work, { ...owner, live }]);
    expect(checkDefinition(value)).toMatchObject({ ok: true, definition: { stages: [work, {
      key: "s-end", live: { role: "r-live", model: { provider_id: "claude-code", model_id: "claude-opus-5-6" }, returns: 2, cardMinutes: 30 },
    }] } });
    expect(issues(value, { roles: ["r-author", "r-check"], models: [sonnet, opus] })).toEqual([["s-end", "live.role_id", "role_unknown"]]);
    expect(issues(definition([work, { ...owner, live: { ...live, returns: 11, cardMinutes: 0 } }]))).toEqual([
      ["s-end", "live.returns", "returns_range"], ["s-end", "live.card_minutes", "minutes_range"],
    ]);
  });

  it("проверяющий на модели автора — отказ; модель другого поставщика с тем же именем — не та же", () => {
    expect(issues(single({ verify: [{ kind: "agent", role: "r-check", model: sonnet }] }))).toEqual([["s-work", "verify.0.model", "verifier_same_model"]]);
    expect(issues(single({ verify: [{ kind: "agent", role: "r-check", model: { ...sonnet, provider_id: "p2" } }] }))).toEqual([]);
  });

  it("сверяются модели всех ролей стадии, не только первой", () => {
    expect(issues(single({ roles: [...work.roles, { role: "r-second", model: opus }] }))).toEqual([["s-work", "verify.0.model", "verifier_same_model"]]);
  });

  it.each([
    ["одновременно ноль", { parallel: 0 }, "parallel", "parallel_range"],
    ["одновременно миллиард", { parallel: 1_000_000_000 }, "parallel", "parallel_range"],
    ["одновременно 21", { parallel: 21 }, "parallel", "parallel_range"],
    ["возвратов нет", { returns: undefined }, "returns", "returns_range"],
    ["возвратов миллиард", { returns: 1_000_000_000 }, "returns", "returns_range"],
    ["возвратов 11", { returns: 11 }, "returns", "returns_range"],
    ["молчание ноль", { cardMinutes: 0 }, "card_minutes", "minutes_range"],
    ["молчание дольше суток", { cardMinutes: 1441 }, "card_minutes", "minutes_range"],
    ["ролей нет", { roles: [] }, "roles", "shape_invalid"],
    ["вида нет", { kind: "merge" }, "kind", "shape_invalid"],
    ["лишнее поле", { model: sonnet }, "", "shape_invalid"],
    ["пустая роль", { roles: [{ role: "", model: sonnet }] }, "roles.0.role_id", "shape_invalid"],
  ])("%s — отказ у поля стадии", (_name, over, field, code) => {
    expect(issues(single(over))).toEqual([["s-work", field, code]]);
  });

  // Ревью К10: негодный ключ мог быть чем угодно, в том числе секретом, — наружу и в журнал команд он не возвращается.
  it.each([
    ["пробелы и кириллица", "hunter2 пароль"],
    ["длиннее 64", "a".repeat(65)],
    ["не строка", 7],
  ])("негодный ключ стадии (%s) заменён номером стадии", (_name, key) => {
    const checked = checkDefinition(definition([work, { ...work, key, parallel: 0 }, owner]));
    expect(checked.ok ? [] : checked.issues.map((found) => [found.stage_key, found.field])).toEqual([["#2", "key"], ["#2", "parallel"]]);
    expect(JSON.stringify(checked)).not.toContain(String(key));
  });

  it("проверяющих на стадии не больше десяти; шаг команд в счёт не идёт", () => {
    const agents = (n: number) => Array.from({ length: n }, () => ({ kind: "agent", role: "r-check", model: opus }));
    expect(issues(single({ verify: agents(10) }))).toEqual([]);
    expect(issues(single({ verify: agents(11) }))).toEqual([["s-work", "verify", "verify_range"]]);
    expect(issues(definition([plan, { ...fanout, verify: [{ kind: "commands" }, ...agents(10)] }, owner]))).toEqual([]);
    expect(issues(single({ verify: agents(5000) }))).toEqual([["s-work", "verify", "verify_range"]]);
  });

  it("крайние значения проходят", () => {
    expect(issues(single({ parallel: 20, returns: 0, cardMinutes: 1440 }))).toEqual([]);
    expect(issues(single({ returns: 10 }))).toEqual([]);
  });

  it.each([
    "../x", "docs/../x", "/etc/x", ".", "./x", "docs/./x", "docs//x", "docs/", ".git/hooks/pre-commit", "a/.GIT/config", "docs\\x", "docs/a\u0000b",
  ])("файл стадии «%s» — отказ", (produces) => {
    expect(issues(single({ produces }))).toEqual([["s-work", "produces", "produces_invalid"]]);
  });

  it("один файл у двух стадий — отказ у второй", () => {
    const stages = [{ ...work, produces: "a.md" }, { ...work, key: "s-two", produces: "a.md" }, owner];
    expect(issues(definition(stages))).toEqual([["s-two", "produces", "produces_invalid"]]);
  });

  it.each([
    ["стадий нет", definition([]), null, "stages", "stages_empty"],
    ["пределов нет", definition([work, owner], { limits: undefined }), null, "limits", "limits_range"],
    ["часов нет", definition([work, owner], { limits: { cards: 9 } }), null, "limits.run_hours", "limits_range"],
    ["часов больше недели", definition([work, owner], { limits: { cards: 9, runHours: 169 } }), null, "limits.run_hours", "limits_range"],
    ["карточек больше 500", definition([work, owner], { limits: { ...limits, cards: 501 } }), null, "limits.cards", "limits_range"],
    ["плану не осталось карточек", definition([plan, fanout, owner], { limits: { ...limits, cards: 2 } }), null, "limits.cards", "limits_range"],
  ])("%s — отказ версии", (_name, value, stage, field, code) => {
    expect(issues(value)).toEqual([[stage, field, code]]);
  });

  it.each([
    ["два ключа", [work, { ...work }, owner], "s-work", "key", "key_duplicate"],
    ["одна роль дважды", [{ ...work, roles: [...work.roles, ...work.roles] }, owner], "s-work", "roles.1.role_id", "role_duplicate"],
    ["команды не у плана", [{ ...work, verify: [{ kind: "commands" }] }, owner], "s-work", "verify.0", "commands_misplaced"],
    ["исполнение без проверки", [plan, { ...fanout, verify: [] }, owner], "s-fan", "verify", "verify_empty"],
    ["план без файла", [{ ...plan, produces: undefined }, fanout, owner], "s-plan", "produces", "produces_invalid"],
    ["за планом не исполнение", [plan, work, owner], "s-plan", "kind", "kind_order"],
    ["исполнение без плана", [work, fanout, owner], "s-fan", "kind", "kind_order"],
    ["владельца нет", [work], "s-work", "kind", "kind_order"],
    ["владелец не последним", [owner, work], "s-end", "kind", "kind_order"],
  ])("%s — отказ", (_name, stages, stage, field, code) => {
    expect(issues(definition(stages as readonly unknown[]))).toContainEqual([stage, field, code]);
  });

  it.each(["src/**", "C:/private", " private", "private ", "a\u2028b", "a\u2029b", "a\u0085b", "a\u0007b"])
    ("сервер версии отвергает защищённый путь %j", (path) => {
      expect(issues(definition([{ ...work, changeBudget: { maxFiles: 16, maxLines: 900, protectedPaths: [path] } }, owner])))
        .toEqual([["s-work", "change_budget.protected_paths.0", "scope_path_invalid"]]);
    });

  it("два владельца — отказ у того, что не последний", () => {
    expect(issues(definition([work, owner, { ...owner, key: "s-end2", produces: "b.md" }]))).toEqual([["s-end", "kind", "kind_order"]]);
  });

  it("роли и модели сверяются с тем, что есть, когда это названо; каталог не получен — модели не сверяются", () => {
    const value = definition([work, owner]);
    expect(issues(value, { roles: ["r-author", "r-check"], models: [sonnet, opus] })).toEqual([]);
    expect(issues(value, { roles: ["r-author"], models: [sonnet] })).toEqual([["s-work", "verify.0.role_id", "role_unknown"], ["s-work", "verify.0.model", "model_unknown"]]);
    expect(issues(value, { roles: ["r-check"], models: null })).toEqual([["s-work", "roles.0.role_id", "role_unknown"]]);
  });
});

// T1575, ворота качества (стык 21).
describe("шаг «качество кода»", () => {
  const limits3 = { complexity: 10, functionLines: 80, fileLines: 600 };
  const quality = { kind: "quality", mode: "no-regression", limits: limits3, byLanguage: { go: { complexity: 15 } } };
  const built = (over: Record<string, unknown> = {}) => ({ ...fanout, verify: [{ kind: "commands" }, { ...quality, ...over }, work.verify[0]] });
  const at = (over: Record<string, unknown> = {}) => issues(definition([plan, built(over), owner]));

  it("принят в любой рабочей стадии; выключенный предел — null", () => {
    expect(at()).toEqual([]);
    expect(at({ mode: "observe", limits: { complexity: null, functionLines: null, fileLines: null }, byLanguage: {} })).toEqual([]);
    expect(issues(single({ verify: [{ ...quality, mode: "strict" }, work.verify[0]] }))).toEqual([]);
  });

  it("два шага на стадии — отказ на втором", () => {
    expect(issues(definition([plan, { ...fanout, verify: [{ kind: "commands" }, quality, quality] }, owner])))
      .toEqual([["s-fan", "verify.2", "quality_duplicate"]]);
  });

  it.each([
    ["сложность 0", { complexity: 0 }, "complexity"], ["сложность 101", { complexity: 101 }, "complexity"],
    ["функция 9", { functionLines: 9 }, "function_lines"], ["функция 2001", { functionLines: 2001 }, "function_lines"],
    ["файл 49", { fileLines: 49 }, "file_lines"], ["файл 20001", { fileLines: 20_001 }, "file_lines"],
  ])("%s — quality_range", (_name, over, field) => {
    expect(at({ limits: { ...limits3, ...over } })).toEqual([["s-fan", `verify.1.limits.${field}`, "quality_range"]]);
  });

  it.each([{ complexity: 1, functionLines: 10, fileLines: 50 }, { complexity: 100, functionLines: 2000, fileLines: 20_000 }])("границы приняты: %j", (edge) => {
    expect(at({ limits: edge })).toEqual([]);
  });

  it("предел языка вне 1–100 — quality_range; негодный режим и лишнее поле — форма", () => {
    expect(at({ byLanguage: { go: { complexity: 101 } } })).toEqual([["s-fan", "verify.1.by_language.go.complexity", "quality_range"]]);
    expect(at({ mode: "fast" })).toEqual([["s-fan", "verify.1.mode", "shape_invalid"]]);
    expect(at({ limits: { ...limits3, lines: 1 } })).toEqual([["s-fan", "verify.1.limits", "shape_invalid"]]);
  });
});
