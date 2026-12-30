// P6A-03: сборка набора навыков — строки 1 и 3–6 таблицы исходов, сквозной литерал, дополнительные (a), (b).
import { describe, expect, it } from "vitest";
import { assembleSkillSet } from "./binding.ts";
import { HASH_A, HASH_B, binding, record } from "./fixtures.ts";

type Raw = Record<string, unknown>;
const CATALOG = () => [record("a"), record("b")];
const run = (selected: unknown, catalog: unknown = CATALOG(), policy?: unknown) =>
  assembleSkillSet({ selected, catalog, policy } as Parameters<typeof assembleSkillSet>[0]);
const without = (key: string) => {
  const b = binding("a");
  delete b[key];
  return b;
};
const entry = (id: string) => ({ binding_id: id, name: `навык-${id}`, tree_hash: HASH_A, mode: "on_request", delivery: "snapshot_inline" });
const BOTH = { ok: true, requested: { skills: [entry("a"), entry("b")] }, excluded: [] };

describe("сквозной литерал", () => {
  it("выбор b, a, b → два навыка в порядке a, b", () => {
    expect(run([binding("b"), binding("a"), binding("b")])).toEqual(BOTH);
  });

  it("(b) каталог из 150 записей и выбор двух даёт тот же выход: невыбранные не попадают", () => {
    const catalog = [...CATALOG(), ...Array.from({ length: 148 }, (_, i) => record(`x${i}`))];
    expect(catalog).toHaveLength(150);
    expect(run([binding("b"), binding("a"), binding("b")], catalog)).toEqual(BOTH);
  });

  it("пустой выбор → пустой список", () => {
    expect(run([])).toEqual({ ok: true, requested: { skills: [] }, excluded: [] });
  });

  it("порядок по binding_id — сравнением строк JS", () => {
    const r = run([binding("a"), binding("B")], [record("a"), record("B")]);
    expect(r.ok && r.requested.skills.map((s) => s.binding_id)).toEqual(["B", "a"]);
  });

  it("(2) одно и то же содержимое у двух привязок: различаются по регистрации, права не объединяются", () => {
    const shared = { tree_hash: HASH_A, sources: [{ id: "reg-a", name: "n" }, { id: "reg-b", name: "n" }], files: [] };
    const r = run([binding("a"), binding("b", { allowed_tools: [] })], [shared]);
    expect(r).toEqual(BOTH);
  });
});

describe("строка 1 — invalid_binding с именем поля", () => {
  const bad = (field: string) => ({ ok: false, code: "invalid_binding", field });
  it.each(["description", "source", "version", "scope", "allowed_tools", "name", "mode", "id", "tree_hash", "delivery"])(
    "(a) нет поля %s", (key) => {
      expect(run([without(key)])).toEqual(bad(key));
    });

  const CASES: [string, Raw, string][] = [
    ["имя пусто", { name: "" }, "name"],
    ["имя из пробелов", { name: "  " }, "name"],
    ["описание пусто", { description: "" }, "description"],
    ["версия пуста", { version: "" }, "version"],
    ["режим вне перечня", { mode: "always" }, "mode"],
    ["источник без вида", { source: { registration_id: "r" } }, "source.kind"],
    ["источник неизвестного вида", { source: { kind: "web" } }, "source.kind"],
    ["область пуста", { scope: { projects: [] } }, "scope.projects"],
    ["разрешённые инструменты не список", { allowed_tools: "all" }, "allowed_tools"],
    ["доставка вне перечня", { delivery: "auto" }, "delivery"],
    ["tree_hash не 64 hex", { tree_hash: "h" }, "tree_hash"],
    ["неизвестное поле", { permissions: ["root"] }, "permissions"],
    ["неизвестное поле источника", { source: { kind: "bb_user", token: "x" } }, "source.token"],
  ];
  it.each(CASES)("%s", (_name, over, field) => {
    expect(run([binding("a", over)])).toEqual(bad(field));
  });

  it("не объект и не список", () => {
    expect(run(["a"])).toEqual(bad("binding"));
    expect(run({})).toEqual(bad("selected"));
  });

  it("строка 1 сильнее строки 2 и 3: дефект второй привязки важнее конфликта и отсутствия", () => {
    const r = run([binding("a", { conflicts_with: ["b"] }), binding("b", { name: "" })], []);
    expect(r).toEqual(bad("name"));
  });
});

describe("строки 3–5 — SkillMissing и исключение по политике", () => {
  const unavailable = { unavailable: "not_text", sources: [{ id: "reg-a", name: "навык-a" }] };
  const PROBLEMS: [string, unknown[], Raw][] = [
    ["записи в каталоге нет", [record("b")], { reason: "not_in_catalog" }],
    ["tree_hash расходится", [record("a", HASH_B), record("b")], { reason: "tree_hash_mismatch" }],
    ["содержимое недоступно", [unavailable, record("b")], { reason: "content_unavailable", content: "not_text" }],
  ];
  const missing = (problem: Raw) => ({ ok: false, code: "SkillMissing", binding_id: "a", ...problem });

  it.each(PROBLEMS)("mandatory, %s → SkillMissing даже с разрешением политики", (_name, catalog, problem) => {
    const selected = [binding("a", { mode: "mandatory" }), binding("b")];
    expect(run(selected, catalog)).toEqual(missing(problem));
    expect(run(selected, catalog, { excludeUnavailable: true })).toEqual(missing(problem));
  });

  it.each(PROBLEMS)("on_request, %s, без разрешения → блокировка", (_name, catalog, problem) => {
    for (const policy of [undefined, {}, { excludeUnavailable: false }, { excludeUnavailable: "true" }]) {
      expect(run([binding("a"), binding("b")], catalog, policy)).toEqual(missing(problem));
    }
  });

  it.each(PROBLEMS)("on_request, %s, с разрешением → исключён и виден в результате", (_name, catalog, problem) => {
    expect(run([binding("a"), binding("b")], catalog, { excludeUnavailable: true })).toEqual({
      ok: true, requested: { skills: [entry("b")] }, excluded: [{ binding_id: "a", ...problem }],
    });
  });

  it("блокировка сильнее исключения: mandatory b блокирует, хотя on_request a можно исключить", () => {
    const r = run([binding("a"), binding("b", { mode: "mandatory" })], [], { excludeUnavailable: true });
    expect(r).toEqual({ ok: false, code: "SkillMissing", binding_id: "b", reason: "not_in_catalog" });
  });

  it.each(["list_truncated", "too_many_files", "file_truncated", "not_text", "read_failed"])("причина %s видна в отказе", (content) => {
    const r = run([binding("a", { mode: "mandatory" })], [{ ...unavailable, unavailable: content }]);
    expect(r).toEqual(missing({ reason: "content_unavailable", content }));
  });

  it("неизвестная причина важнее известной у того же навыка: политика его не исключает, в любом порядке записей", () => {
    const known = { ...unavailable, unavailable: "read_failed" };
    const unknown = { ...unavailable, unavailable: "later" };
    for (const catalog of [[known, unknown], [unknown, known], [record("a", HASH_B), unknown]]) {
      expect(run([binding("a")], catalog, { excludeUnavailable: true })).toEqual(missing({ reason: "unknown_reason" }));
    }
  });

  it("неизвестная причина недоступности — отказ, исключить по политике нельзя", () => {
    const r = run([binding("a")], [{ ...unavailable, unavailable: "later" }], { excludeUnavailable: true });
    expect(r).toEqual(missing({ reason: "unknown_reason" }));
  });
});

// P6A-03b (D535): зависимость от невыбранной привязки — отказ; частичного набора нет.
describe("depends_on", () => {
  const unmet = (binding_id: string, dependency_id: string) => ({ ok: false, code: "dependency_unsatisfied", binding_id, dependency_id });
  const a = (over: Raw = {}) => binding("a", { depends_on: ["b"], ...over });

  it("(1) a зависит от b, b не выбрана → dependency_unsatisfied с обоими идентификаторами", () => {
    expect(run([a()])).toEqual(unmet("a", "b"));
    expect(run([a()], [], { excludeUnavailable: true })).toEqual(unmet("a", "b"));
  });

  it("(2) выбраны a и b → успех, порядок a, b", () => {
    expect(run([binding("b"), a()])).toEqual(BOTH);
  });

  it("(3) b выбрана, недоступна и исключена по политике → тот же отказ для a; без разрешения — блокировка по b", () => {
    const catalog = [record("a")];
    expect(run([a(), binding("b")], catalog, { excludeUnavailable: true })).toEqual(unmet("a", "b"));
    expect(run([a(), binding("b")], catalog)).toEqual({ ok: false, code: "SkillMissing", binding_id: "b", reason: "not_in_catalog" });
    expect(run([a({ mode: "mandatory" }), binding("b")], catalog, { excludeUnavailable: true })).toEqual(unmet("a", "b"));
  });

  it("зависящая привязка сама исключена вместе с зависимостью → тоже отказ, а не пустой набор", () => {
    expect(run([a(), binding("b")], [], { excludeUnavailable: true })).toEqual(unmet("a", "b"));
  });

  it("(4) конфликт раньше недостающей зависимости → skill_conflict", () => {
    const r = run([binding("a", { depends_on: ["z"], conflicts_with: ["b"] }), binding("b")]);
    expect(!r.ok && r.code).toBe("skill_conflict");
  });

  it("зависимость раньше доступности: недостающая видна, даже если самой привязки нет в каталоге", () => {
    expect(run([a({ mode: "mandatory" })], [])).toEqual(unmet("a", "b"));
  });

  it("называется первая недостающая: по порядку привязок, затем по списку depends_on", () => {
    expect(run([binding("b", { depends_on: ["y"] }), binding("a", { depends_on: ["b", "x", "w"] })])).toEqual(unmet("a", "x"));
  });

  it("зависимость на саму себя проверку проходит", () => {
    expect(run([binding("a", { depends_on: ["a"] }), binding("b")])).toEqual(BOTH);
  });
});
