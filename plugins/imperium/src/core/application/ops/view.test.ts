// P3B-04: просмотр — view.filter, view.history, view.search (проверка 5). Результат — ссылки на сущности в пределах области субъекта.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, ANON, createOpsKit, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedCampaign("c2", { project_id: "p2" });
  k.seedTask("T-0001", { title: "Изменение ТЗ платформы" });
  k.seedTask("T-0002", { title: "Фикс сборки", phase: "work", priority: 3 });
  k.seedTask("T-0003", { title: "ТЗ чужого проекта", campaign_id: "c2", project_id: "p2" });
  k.seedTask("T-0004", { title: "Ожидает паузы", phase: "work", availability: "blocked", block_reason: "dependency_open", priority: 7 });
});
afterEach(() => k.close());

const ids = (r: { entity_refs: readonly { id: string }[] }) => r.entity_refs.map((e) => e.id);
const search = (query: unknown, scope: Record<string, string> = { project: "p1" }, extra: Record<string, unknown> = {}) =>
  k.execute("view.search", { scope, payload: { query, ...extra }, actor: ANON });
const filter = (payload: Record<string, unknown>, scope: Record<string, string> = { project: "p1" }) => k.execute("view.filter", { scope, payload, actor: ANON });
const code = (r: { error?: { code: string } }) => r.error?.code;

describe("view.search", () => {
  it("(5) по подстроке «ТЗ» находит «Изменение ТЗ платформы» (кириллица), чужой проект не виден", () => {
    const r = search("ТЗ");
    expect(r.status).toBe("ok");
    expect(ids(r)).toEqual(["T-0001"]);
    expect(r.entity_refs[0]).toEqual({ type: "task", id: "T-0001", rev: 1 });
  });
  it("регистр не важен для кириллицы и латиницы", () => {
    expect(ids(search("тз"))).toEqual(["T-0001"]);
    expect(ids(search("ФИКС"))).toEqual(["T-0002"]);
  });
  it("(5) по идентификатору T-… тоже; чужую задачу по её идентификатору найти нельзя", () => {
    expect(ids(search("T-0002"))).toEqual(["T-0002"]);
    expect(ids(search("t-000"))).toEqual(["T-0001", "T-0002", "T-0004"]);
    expect(ids(search("T-0003"))).toEqual([]);
    expect(ids(search("T-0003", { project: "p2" }))).toEqual(["T-0003"]);
  });
  it("область по кампании ограничивает так же", () => {
    expect(ids(search("ТЗ", { campaign: "c2" }))).toEqual(["T-0003"]);
  });
  it("предел числа результатов", () => {
    expect(ids(search("T-", { project: "p1" }, { limit: 2 }))).toEqual(["T-0001", "T-0002"]);
  });
  it("отказы: нет области, пустой запрос, лишний предел", () => {
    expect(code(search("ТЗ", {}))).toBe("scope_required");
    expect(code(search("   "))).toBe("invalid_payload");
    expect(code(search("x", { project: "p1" }, { limit: 0 }))).toBe("invalid_payload");
    expect(code(search("x", { project: "p1" }, { limit: 201 }))).toBe("invalid_payload");
  });
  it("просмотр ничего не меняет в задачах", () => {
    const before = JSON.stringify(k.rows("SELECT * FROM task ORDER BY id"));
    search("ТЗ");
    filter({ phase: "work" });
    expect(JSON.stringify(k.rows("SELECT * FROM task ORDER BY id"))).toBe(before);
  });
});

describe("view.filter", () => {
  it("по фазе, порядок — приоритет по убыванию, затем идентификатор", () => {
    expect(ids(filter({ phase: "work" }))).toEqual(["T-0004", "T-0002"]);
  });
  it("по доступности и причине блокировки", () => {
    expect(ids(filter({ availability: "blocked", block_reason: "dependency_open" }))).toEqual(["T-0004"]);
    expect(ids(filter({ availability: "paused" }))).toEqual([]);
  });
  it("без условий — все задачи области; чужой проект не виден", () => {
    expect(ids(filter({}))).toEqual(["T-0004", "T-0002", "T-0001"]);
  });
  it("значение вне словаря и нет области — отказ", () => {
    expect(code(filter({ phase: "done" }))).toBe("invalid_payload");
    expect(code(filter({ block_reason: "other" }))).toBe("invalid_payload");
    expect(code(filter({}, {}))).toBe("scope_required");
  });
  it("агент A1 claimed читает так же (наблюдение входит в A0)", () => {
    const r = k.execute("view.filter", { scope: { project: "p1" }, payload: { phase: "work" }, actor: agent("x", "A1claimed") });
    expect(ids(r)).toEqual(["T-0004", "T-0002"]);
  });
});

describe("область одной задачи и закрытые фазы (T558-06, T558-07)", () => {
  it("scope.task ограничивает поиск и фильтр: другие задачи проекта не видны", () => {
    expect(ids(search("T-", { project: "p1", task: "T-0002" }))).toEqual(["T-0002"]);
    expect(ids(search("ТЗ", { project: "p1", task: "T-0002" }))).toEqual([]);
    expect(ids(filter({}, { project: "p1", task: "T-0002" }))).toEqual(["T-0002"]);
    expect(ids(filter({ phase: "ready" }, { project: "p1", task: "T-0002" }))).toEqual([]);
    expect(ids(search("T-", { task: "T-0002" }))).toEqual(["T-0002"]);
    expect(filter({}, { project: "p1", task: "T-0002" }).entity_refs).toHaveLength(1);
  });
  it("по умолчанию фильтр скрывает archived и cancelled; явный выбор фазы их показывает", () => {
    k.seedTask("T-0005", { title: "Архивная", phase: "archived" });
    k.seedTask("T-0006", { title: "Отменённая", phase: "cancelled" });
    expect(ids(filter({}))).toEqual(["T-0004", "T-0002", "T-0001"]);
    expect(ids(filter({ phase: "archived" }))).toEqual(["T-0005"]);
    expect(ids(filter({ phase: "cancelled" }))).toEqual(["T-0006"]);
  });
});

describe("view.history", () => {
  it("события задачи, новые первыми: ссылки типа event с номером события", () => {
    k.execute("task.update", { scope: { task: "T-0001" }, payload: { title: "Иначе" }, actor: OWNER });
    k.execute("task.pause", { scope: { task: "T-0001" }, actor: OWNER });
    const r = k.execute("view.history", { scope: { task: "T-0001", project: "p1" }, actor: ANON });
    expect(r.status).toBe("ok");
    const rows = k.rows<{ id: string; seq: number; action: string }>("SELECT id, seq, action FROM event WHERE action IN ('task.update','task.pause') ORDER BY seq DESC");
    expect(rows.map((e) => e.action)).toEqual(["task.pause", "task.update"]);
    expect(r.entity_refs).toEqual(rows.map((e) => ({ type: "event", id: e.id, rev: e.seq })));
  });
  it("чужая задача и отсутствие задачи — отказ", () => {
    expect(code(k.execute("view.history", { scope: { task: "T-0003", project: "p1" }, actor: ANON }))).toBe("scope_mismatch");
    expect(code(k.execute("view.history", { scope: { task: "zz" }, actor: ANON }))).toBe("task_not_found");
    expect(code(k.execute("view.history", { scope: { project: "p1" }, actor: ANON }))).toBe("scope_required");
  });
  it("предел числа событий", () => {
    k.execute("task.update", { scope: { task: "T-0001" }, payload: { title: "1" }, actor: OWNER });
    k.execute("task.update", { scope: { task: "T-0001" }, payload: { title: "2" }, actor: OWNER });
    expect(k.execute("view.history", { scope: { task: "T-0001" }, payload: { limit: 1 }, actor: ANON }).entity_refs).toHaveLength(1);
  });
});
