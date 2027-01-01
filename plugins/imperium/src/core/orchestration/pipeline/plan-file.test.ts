import { beforeAll, describe, expect, it } from "vitest";
import { startGraphCore } from "../../../../tests/support/rust-graph.ts";
import { parsePlan, planReviewFlags } from "./plan-file.ts";
import { readPlan } from "./plans.ts";

let core: Awaited<ReturnType<typeof startGraphCore>>;
beforeAll(async () => { core = await startGraphCore(); }, 120_000);

const card = (key: string, over: Record<string, unknown> = {}) =>
  ({ key, title: `Задача ${key}`, what: "Сделать", after: [], commands: ["go test ./..."], ...over });
const parse = (cards: unknown, over: { maxCards?: number; roles?: readonly string[]; verifyCount?: number } = {}) =>
  parsePlan(JSON.stringify({ cards }), { core, maxCards: 10, roles: ["developer", "tester"], ...over });

it("показывает первые 20 флагов плана и число остальных", () => {
  const cards = Array.from({ length: 22 }, (_, index) => ({ key: `a${String(index + 1).padStart(2, "0")}`, after: [], covers: [] }));
  const outcome = planReviewFlags(cards);
  expect(outcome).toEqual({ flags: [
    "empty:a01", "empty:a02", "empty:a03", "empty:a04", "empty:a05", "empty:a06", "empty:a07", "empty:a08", "empty:a09", "empty:a10",
    "empty:a11", "empty:a12", "empty:a13", "empty:a14", "empty:a15", "empty:a16", "empty:a17", "empty:a18", "empty:a19", "empty:a20",
  ], omitted: 2 });
});

describe("план исследования", () => {
  const roles = ["imperium-product", "imperium-code", "imperium-tech", "imperium-scout"] as const;
  const cards = [
    card("product", { role: "imperium-product", commands: ["grep -Eq '^Охват:[[:blank:]]+[^[:space:]]' docs/imperium/c1/product.md && grep -Eq '^Вывод:[[:blank:]]+[^[:space:]]' docs/imperium/c1/product.md"] }),
    card("local", { role: "imperium-code", commands: ["grep -Eq '^Охват:[[:blank:]]+[^[:space:]]' docs/imperium/c1/local.md && grep -Eq '^Вывод:[[:blank:]]+[^[:space:]]' docs/imperium/c1/local.md"] }),
    card("tech", { role: "imperium-tech", commands: ["grep -Eq '^Охват:[[:blank:]]+[^[:space:]]' docs/imperium/c1/tech.md && grep -Eq '^Вывод:[[:blank:]]+[^[:space:]]' docs/imperium/c1/tech.md"] }),
    card("web", { role: "imperium-scout", after: ["local"], commands: ["grep -Eq '^Охват:[[:blank:]]+[^[:space:]]' docs/imperium/c1/web.md && grep -Eq '^Вывод:[[:blank:]]+[^[:space:]]' docs/imperium/c1/web.md"] }),
  ];
  const read = (input: unknown) => {
    const context = { maxCards: 10, roles, researchRun: "c1" };
    return readPlan({ kind: "text", text: JSON.stringify({ cards: input }) }, core, context);
  };
  it("принимает четыре отчёта, только разведчик ждёт местного поиска", () => {
    const parsed = read(cards);
    expect(parsed?.ok && parsed.cards.map(({ role, after }) => [role, after]))
      .toEqual([["imperium-product", []], ["imperium-code", []], ["imperium-tech", []], ["imperium-scout", ["local"]]]);
  });
  it("сохраняет оценку исследования вместе с карточкой", () => {
    const parsed = read([{ ...cards[0], estimate: { author: [60, 120, 300], finish: [1, 2, 5] } }, ...cards.slice(1)]);
    expect(parsed).toMatchObject({ ok: true, cards: [
      { key: "product", estimate: { author: [60, 120, 300], verify: null, finish: [1, 2, 5] } },
      { key: "local" }, { key: "tech" }, { key: "web", after: ["local"] },
    ] });
  });
  it("возвращает план без связи у разведчика", () => {
    expect(read([...cards.slice(0, 3), { ...cards[3], after: [] }]))
      .toEqual({ ok: false, code: "shape", key: "web", field: "after" });
  });
  it("возвращает план с двумя разведчиками", () => {
    expect(read([...cards.slice(0, 2), { ...cards[2], role: "imperium-scout" }, cards[3]]))
      .toEqual({ ok: false, code: "shape", field: "roles" });
  });
  it("возвращает план с проверкой пустого отчёта и отдельно называет отсутствие команд", () => {
    expect(read([ { ...cards[0], commands: ["test -f docs/imperium/c1/product.md"] }, ...cards.slice(1) ]))
      .toEqual({ ok: false, code: "shape", key: "product", field: "commands" });
    expect(read([{ ...cards[0], commands: undefined }, ...cards.slice(1)]))
      .toEqual({ ok: false, code: "no_commands", key: "product" });
  });
});

describe("plan.json техлида", () => {
  it("сохраняет необязательные ссылки на изменения схемы и возвращает неизвестную", () => {
    const read = (items: unknown[]) => parsePlan(JSON.stringify({ cards: items }), {
      core, maxCards: 10, roles: ["developer"], schemeChanges: ["block:api"],
    });
    expect(read([card("a", { schemeChanges: ["block:api"] }), card("b")])).toMatchObject({
      ok: true, cards: [{ key: "a", schemeChanges: ["block:api"] }, { key: "b" }],
    });
    expect(read([card("a", { schemeChanges: ["block:absent"] })])).toEqual({
      ok: false, code: "unknown_scheme_change", key: "a", ids: ["block:absent"],
    });
  });
  const revision = { taskId: "analyst", round: 1, head: "head", path: "docs/requirements.md", fileHash: "hash" };
  const checked = (items: unknown[]) => parsePlan(JSON.stringify({ cards: items }), {
    core, maxCards: 10, roles: ["developer"], requirements: { revision, ids: ["R1", "R2"] },
  });

  it("сохраняет ожидаемые пути и принимает старый план без поля", () => {
    const result = parse([card("a", { paths: ["src/Модуль.ts", "docs/"] }), card("b")]);
    expect(result).toMatchObject({ ok: true, cards: [{ key: "a", paths: ["src/Модуль.ts", "docs/"] }, { key: "b" }] });
    expect(result.ok && result.cards[1]).not.toHaveProperty("paths");
    expect(parse([card("a", { paths: ["src/../protected.txt"] })]))
      .toEqual({ ok: false, code: "shape", key: "a", field: "paths.0", detail: "Укажите файл или каталог без звёздочек." });
  });

  it.each(["src/**", "src/a?.ts", "src/[ab]", "src/{a,b}", "C:/private", "C:private", " src/a", "src/a ", "x\u2028y", "x\u2029y", "x\u0085y", "x\u0007y"])
    ("отвергает недопустимое место правок %j", (path) => {
      expect(parse([card("a", { paths: [path] })]))
        .toEqual({ ok: false, code: "shape", key: "a", field: "paths.0", detail: "Укажите файл или каталог без звёздочек." });
    });

  it("называет пропущенные, чужие и повторённые номера", () => {
    expect(checked([card("a", { covers: ["R1"] }), card("b", { covers: ["R1"] })]))
      .toEqual({ ok: false, code: "uncovered_requirements", ids: ["R2"] });
    expect(checked([card("a", { covers: ["R1"] }), card("b", { covers: ["R9"] })]))
      .toEqual({ ok: false, code: "unknown_requirement", key: "b", ids: ["R9"] });
    expect(checked([card("b", { covers: ["R1", "R1", "R2"] })]))
      .toEqual({ ok: false, code: "duplicate_covers", key: "b", ids: ["R1"] });
    expect(checked([card("a", { covers: ["R1", "R2"] }), card("b")]))
      .toEqual({ ok: false, code: "shape", key: "b", field: "covers" });
    expect(checked([card("a", { covers: ["R9"], after: ["ghost"] })]))
      .toEqual({ ok: false, code: "unknown_after", key: "a" });
  });

  it("в плане с уровнями пропущенное покрытие карточки считается пустым, если требования покрыты", () => {
    const read = (items: unknown[]) => parsePlan(JSON.stringify({ cards: items }), {
      core, maxCards: 10, roles: ["developer"], requirements: { revision: { ...revision, hasLevels: true }, ids: ["R1", "R2"] },
    });
    expect(read([card("a", { covers: ["R1", "R2"] }), card("b")])).toMatchObject({
      ok: true, cards: [{ key: "a", covers: ["R1", "R2"] }, { key: "b", covers: [] }],
    });
    expect(read([card("a", { covers: ["R1"] }), card("b")])).toEqual({ ok: false, code: "uncovered_requirements", ids: ["R2"] });
  });

  it("закрепляет редакцию, покрытия и независимый пробел оценки F1", () => {
    expect(checked([
      card("a", { covers: ["R1"] }),
      card("b", { covers: ["R1", "R2"], after: ["a"], estimate: { author: [120, 60, 300] } }),
      card("helpers", { covers: [] }),
    ])).toMatchObject({
      ok: true, requirementsRevision: { taskId: "analyst", round: 1, head: "head", path: "docs/requirements.md", fileHash: "hash" },
      cards: [{ key: "a", covers: ["R1"] }, { key: "b", covers: ["R1", "R2"], after: ["a"], estimateGaps: ["invalid_estimate"] },
        { key: "helpers", covers: [] }],
    });
  });
  it("сохраняет обе допустимые тройки на границах и отбрасывает постороннее поле", () => {
    expect(parse([
      card("a", { estimate: { author: [1, 1, 1], verify: [[10, 20, 40]], finish: [1, 2, 5], note: "Не хранится" } }),
      card("b", { estimate: { author: [31536000, 31536000, 31536000], verify: [[10, 20, 40]], finish: [1, 2, 5] } }),
    ], { verifyCount: 1 })).toMatchObject({ ok: true, cards: [
      { estimate: { author: [1, 1, 1], verify: [[10, 20, 40]], finish: [1, 2, 5] }, estimateGaps: [] },
      { estimate: { author: [31536000, 31536000, 31536000], verify: [[10, 20, 40]], finish: [1, 2, 5] }, estimateGaps: [] },
    ] });
    const result = parse([card("a", { estimate: { author: [1, 1, 1], note: "Не хранится" } })]);
    if (!result.ok) throw new Error(result.code);
    expect(result.cards[0]!.estimate).not.toHaveProperty("note");
  });

  it.each([[0, 1, 1], [1, 1, 31536001], [120, 60, 300], [1, 1.5, 2]])("отбрасывает только недопустимую оценку", (low, likely, high) => {
    expect(parse([card("a"), card("b", { after: ["a"], estimate: { author: [low, likely, high] } })])).toEqual({ ok: true, cards: [
      { ...card("a"), role: null, label: null },
      { ...card("b", { after: ["a"] }), role: null, label: null, estimate: null, estimateGaps: ["invalid_estimate"] },
    ] });
  });

  it("снимает все оценки проверок при расхождении длины", () => {
    expect(parse([card("a", { estimate: { author: [60, 120, 300], verify: [[10, 20, 40]], finish: [0, 2, 5] } })],
      { verifyCount: 2 })).toMatchObject({ ok: true, cards: [
      { estimate: { author: [60, 120, 300], verify: null, finish: null }, estimateGaps: ["verify_count_mismatch", "invalid_finish"] },
    ] });
  });
  it("отдаёт карточки в порядке файла; без роли — null", () => {
    expect(parse([card("api"), card("ui", { after: ["api"], role: "tester", label: "Сквозной сценарий" })])).toEqual({
      ok: true,
      cards: [
        { key: "api", title: "Задача api", what: "Сделать", role: null, label: null, after: [], commands: ["go test ./..."] },
        { key: "ui", title: "Задача ui", what: "Сделать", role: "tester", label: "Сквозной сценарий", after: ["api"], commands: ["go test ./..."] },
      ],
    });
  });

  it.each([
    ["не JSON", "{cards", { code: "not_json" }],
    ["нет списка карточек", "{}", { code: "shape", field: "cards" }],
    ["пустой список", '{"cards":[]}', { code: "shape", field: "cards" }],
    ["лишнее поле файла", '{"cards":[{}],"extra":1}', { code: "shape", field: "extra" }],
  ])("отклоняет: %s", (_name, text, rejection) => {
    expect(parsePlan(text, { core, maxCards: 10, roles: ["developer"] })).toEqual({ ok: false, ...rejection });
  });

  it("отклоняет цикл и называет карточки", () => {
    const result = parse([card("a", { after: ["b"] }), card("b", { after: ["a"] })]);
    expect(result).toMatchObject({ ok: false, code: "cycle" });
    expect(result.ok === false && result.path).toEqual(expect.arrayContaining(["a", "b"]));
  });

  it("отклоняет зависимость от самой себя как цикл", () => {
    expect(parse([card("a", { after: ["a"] })])).toMatchObject({ ok: false, code: "cycle" });
  });

  it("принимает ровно предел карточек и отклоняет на одну больше", () => {
    expect(parse([card("a"), card("b")], { maxCards: 2 }).ok).toBe(true);
    expect(parse([card("a"), card("b"), card("c")], { maxCards: 2 })).toEqual({ ok: false, code: "too_many" });
  });

  it("отклоняет вложенный план", () => {
    expect(parse([card("a", { cards: [card("b")] })])).toEqual({ ok: false, code: "nested", key: "a" });
  });

  it.each([
    ["команд нет", { commands: undefined }],
    ["список команд пуст", { commands: [] }],
  ])("отклоняет карточку, у которой %s", (_name, over) => {
    expect(parse([card("a"), card("b", over)])).toEqual({ ok: false, code: "no_commands", key: "b" });
  });

  it("отклоняет роль вне списка стадии", () => {
    expect(parse([card("a", { role: "owner" })])).toEqual({ ok: false, code: "role", key: "a" });
  });

  it("отклоняет повтор ключа", () => {
    expect(parse([card("a"), card("a")])).toEqual({ ok: false, code: "duplicate_key", key: "a" });
  });

  it("отклоняет связь на неизвестную карточку", () => {
    expect(parse([card("a", { after: ["ghost"] })])).toEqual({ ok: false, code: "unknown_after", key: "a" });
    expect(parse([card("a", { after: ["ghost"], estimate: { author: [120, 60, 300] } })]))
      .toEqual({ ok: false, code: "unknown_after", key: "a" });
  });

  it.each([
    ["ключ с пробелом", { key: "a b" }, { field: "key", key: "a b" }],
    ["пустое название", { title: "  " }, { field: "title", key: "a" }],
    ["пустая команда", { commands: ["  "] }, { field: "commands.0", key: "a" }],
    ["команда с переводом строки", { commands: ["go test ./...\nrm -rf /"] }, { field: "commands.0", key: "a" }],
    ["команда с NUL", { commands: ["go\u0000test"] }, { field: "commands.0", key: "a" }],
    ["неизвестное поле", { model: "opus" }, { field: "model", key: "a" }],
  ])("отклоняет форму и называет карточку и поле: %s", (_name, over, where) => {
    expect(parse([card("a", over)])).toEqual({ ok: false, code: "shape", ...where });
  });

  it("повтор связи считает одной", () => {
    const result = parse([card("a"), card("b", { after: ["a", "a"] })]);
    expect(result.ok && result.cards[1]!.after).toEqual(["a"]);
  });
});
