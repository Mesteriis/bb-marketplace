import { describe, expect, it } from "vitest";
import type { KvPort } from "../../storage/kv-port.ts";
import { createViewOperations } from "./view-state.ts";

function memoryKv() {
  const rows = new Map<string, string>();
  const kv: KvPort = {
    get: async <T>(key: string) => (rows.has(key) ? (JSON.parse(rows.get(key)!) as T) : undefined),
    set: async (key, value) => void rows.set(key, JSON.stringify(value)),
  };
  return { kv, rows };
}

const VIEW = { projectId: "p1", filters: { host: ["h7"] }, panes: { leftCollapsed: true, rightCollapsed: false } };
const EMPTY = { rev: 0, view: { projectId: null, filters: {}, panes: null } };

describe("view.load / view.save (kv, вне домена)", () => {
  it("без сохранённого значения — ревизия 0 и пустой вид", async () => {
    expect(await createViewOperations(memoryKv().kv).load()).toEqual(EMPTY);
  });
  it("сохранение пишет один ключ imperium.view; ревизия растёт; чтение другим экземпляром даёт то же", async () => {
    const { kv, rows } = memoryKv();
    const ops = createViewOperations(kv);
    expect(await ops.save(VIEW)).toEqual({ rev: 1 });
    expect(await ops.save(VIEW)).toEqual({ rev: 2 });
    expect([...rows.keys()]).toEqual(["imperium.view"]);
    expect(await createViewOperations(kv).load()).toEqual({ rev: 2, view: VIEW });
  });
  it("одновременные сохранения не теряют ревизию", async () => {
    const ops = createViewOperations(memoryKv().kv);
    expect(await Promise.all([ops.save(VIEW), ops.save(VIEW), ops.save(VIEW)])).toEqual([{ rev: 1 }, { rev: 2 }, { rev: 3 }]);
  });
  it.each([
    ["лишнее поле (доменная сущность)", { ...VIEW, tasks: [{ id: "t1" }] }],
    ["прокрутка", { ...VIEW, scroll: { board: 10 } }],
    ["лишнее поле раскладки", { ...VIEW, panes: { leftCollapsed: true, rightCollapsed: false, width: 500 } }],
    ["нет поля", { projectId: "p1", filters: {} }],
    ["фильтр не список строк", { ...VIEW, filters: { host: [{ id: "h7" }] } }],
    ["имя фильтра вне формата", { ...VIEW, filters: { "Хост узла": [] } }],
    ["пустой ID проекта", { ...VIEW, projectId: "" }],
    ["ID длиннее 200", { ...VIEW, projectId: "p".repeat(201) }],
    ["значение длиннее 200", { ...VIEW, filters: { host: ["h".repeat(201)] } }],
    ["больше 100 значений", { ...VIEW, filters: { host: Array.from({ length: 101 }, (_, i) => `h${i}`) } }],
    ["больше 16 КБ", { ...VIEW, filters: Object.fromEntries(["a", "b"].map((k) => [k, Array.from({ length: 100 }, () => "h".repeat(100))])) }],
  ])("строгая схема: %s — отказ, в kv ничего", async (_name, input) => {
    const { kv, rows } = memoryKv();
    await expect(createViewOperations(kv).save(input)).rejects.toThrow();
    expect(rows.size).toBe(0);
  });
  it("повреждённое значение в kv читается как пустое, сохранение восстанавливает", async () => {
    const { kv, rows } = memoryKv();
    rows.set("imperium.view", JSON.stringify({ rev: "7", view: 3 }));
    const ops = createViewOperations(kv);
    expect(await ops.load()).toEqual(EMPTY);
    expect(await ops.save(VIEW)).toEqual({ rev: 1 });
  });
  it("предел ровно 16 384 знака: столько принимается, на знак больше — нет", async () => {
    const sized = (total: number) => {
      const a = Array.from({ length: 80 }, () => "h".repeat(200));
      const base = { projectId: null, filters: { a, b: ["x"] }, panes: null };
      return { ...base, filters: { a, b: ["x".repeat(total - JSON.stringify(base).length + 1)] } };
    };
    expect([JSON.stringify(sized(16_384)).length, JSON.stringify(sized(16_385)).length]).toEqual([16_384, 16_385]);
    const ops = createViewOperations(memoryKv().kv);
    expect(await ops.save(sized(16_384))).toEqual({ rev: 1 });
    await expect(ops.save(sized(16_385))).rejects.toThrow("view_too_large");
  });
  it("лишнее поле рядом с ревизией в kv — значение не принимается", async () => {
    const { kv, rows } = memoryKv();
    rows.set("imperium.view", JSON.stringify({ rev: 3, view: VIEW, tasks: ["t1"] }));
    expect(await createViewOperations(kv).load()).toEqual(EMPTY);
  });
  it("вид без пояса читается как прежде; пояс необязателен и сохраняется", async () => {
    const { kv, rows } = memoryKv();
    rows.set("imperium.view", '{"rev":4,"view":{"projectId":"p1","filters":{},"panes":null}}');
    const ops = createViewOperations(kv);
    expect(await ops.load()).toEqual({ rev: 4, view: { projectId: "p1", filters: {}, panes: null } });
    expect(await ops.save({ ...VIEW, timeZone: "Asia/Tokyo" })).toEqual({ rev: 5 });
    expect((await ops.load()).view.timeZone).toBe("Asia/Tokyo");
  });
  it.each([
    ["пустой", ""],
    ["длиннее 64", "A".repeat(65)],
    ["пробел", "Asia/ Tokyo"],
    ["кириллица", "Москва"],
    ["не строка", 3],
  ])("пояс вида: %s — отказ", async (_name, timeZone) => {
    await expect(createViewOperations(memoryKv().kv).save({ ...VIEW, timeZone })).rejects.toThrow();
  });
  it("отказ kv не проглатывается, следующее сохранение работает", async () => {
    const { kv } = memoryKv();
    let fail = true;
    const ops = createViewOperations({ get: kv.get, set: async (k, v) => { if (fail) throw new Error("kv down"); await kv.set(k, v); } });
    await expect(ops.save(VIEW)).rejects.toThrow("kv down");
    fail = false;
    expect(await ops.save(VIEW)).toEqual({ rev: 1 });
  });
});
