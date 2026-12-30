// QD-08: сравнение старой и новой версии `listedSnapshot` и `spawnThread` (src/adapters/bb/threads.ts)
// на общем наборе входов (qd-08.cases.ts). Эталон qd-08.golden.json записан с базы 32b0eb9e4 до правок.
// Две записи эталона (ответ `spawn` пустой и без треда) изменены по таблице исходов P3C-02e; префикс названия «[Империум] »
// во всех записях заменён на «🦅 » по решению владельца (T1575). Остальное — базы.
// Литералы ниже заданы явно из карточки QD-08; при расхождении с базой они называются в отчёте.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CASES, request, runCase, type Case, type Recorded } from "./qd-08.cases.ts";

const golden = JSON.parse(readFileSync(new URL("./qd-08.golden.json", import.meta.url), "utf8")) as Recorded[];
const byName = new Map(golden.map((g) => [g.name, g]));

const calls = (r: Recorded, method: string) => r.log.filter((e) => Array.isArray(e) && e[0] === method);

describe("QD-08: сравнение с эталоном базы 32b0eb9e4", () => {
  it("набор входов совпадает с эталоном по именам и порядку", () => {
    expect(CASES.map((c) => c.name)).toEqual(golden.map((g) => g.name));
  });

  it.each(CASES.map((c) => [c.name, c] as const))("%s", async (name, c) => {
    expect(await runCase(c)).toEqual(byName.get(name));
  });
});

describe("QD-08: литералы карточки (ожидания заданы явно)", () => {
  const run = (c: Case) => runCase(c);

  it("пустая первая страница: успех [], один запрос списка, метаданных 0", async () => {
    const r = await run({ name: "lit empty", call: "list", script: { total: 0 } });
    expect(r.result).toEqual({ ok: true, value: [] });
    expect(calls(r, "list")).toHaveLength(1);
    expect(calls(r, "meta")).toHaveLength(0);
  });

  it("страницы: 49 строк — один запрос, 50 и 51 — два", async () => {
    expect(calls(await run({ name: "p49", call: "list", script: { total: 49 } }), "list")).toHaveLength(1);
    expect(calls(await run({ name: "p50", call: "list", script: { total: 50 } }), "list")).toHaveLength(2);
    expect(calls(await run({ name: "p51", call: "list", script: { total: 51 } }), "list")).toHaveLength(2);
  });

  it("1000 полных страниц: отказ `host list did not end`, запросов списка 1000", async () => {
    const r = await run({ name: "lit cap", call: "list", script: { total: 50_000 } });
    expect(r.result).toEqual({ ok: false, error: { code: "AdapterUnavailable", message: "host list did not end" } });
    expect(calls(r, "list")).toHaveLength(1000);
  });

  it("метаданные читаются пакетами по 10: одновременно не больше 10, всего 50 чтений", async () => {
    const r = await run({ name: "lit concurrency", call: "list", script: { total: 50 } });
    expect(r.maxInFlight).toBe(10);
    expect(calls(r, "meta")).toHaveLength(50);
  });

  it("модель строки списка — null, повтор id даёт одну строку", async () => {
    const r = await run({ name: "lit dup", call: "list", script: { ids: ["r0", "r0", "r1"] } });
    expect(r.result).toMatchObject({ ok: true });
    const value = (r.result as { value: Array<{ id: string; model: unknown }> }).value;
    expect(value.map((s) => s.id)).toEqual(["r0", "r1"]);
    expect(value.every((s) => s.model === null)).toBe(true);
  });

  it("тред потерян (404 и 404 на get): строка пропущена, список успешен", async () => {
    const r = await run({
      name: "lit lost",
      call: "list",
      script: { total: 2, meta: { r0: ["404"], r1: ["ok"] }, get: { r0: ["404"] } },
    });
    const value = (r.result as { value: Array<{ id: string }> }).value;
    expect(value.map((s) => s.id)).toEqual(["r1"]);
  });

  it("тред жив, метаданные нечитаемы повторно: AdapterUnavailable с текстом карточки", async () => {
    const r = await run({
      name: "lit unreadable",
      call: "list",
      script: { total: 1, meta: { r0: ["404", "404"] }, get: { r0: ["ok"] } },
    });
    // База добавляет originalDetail (тело второго 404); в тексте карточки его нет — расхождение названо в отчёте.
    expect(r.result).toEqual({
      ok: false,
      error: {
        code: "AdapterUnavailable",
        message: "thread metadata is unreadable while the thread exists",
        originalDetail: JSON.stringify({ status: 404, code: "not_found", message: "thread is gone" }),
      },
    });
  });

  it("бюджет 999 мс после предпроверки: AdapterTimeout до вызова spawn", async () => {
    const r = await run({
      name: "lit 999",
      call: "spawn",
      request: request({ parentThreadId: "parent" }),
      options: { timeoutMs: 1000 },
      script: { get: { parent: ["ok"] }, advance: { parent: 1 } },
    });
    expect(r.result).toMatchObject({
      ok: false,
      error: { code: "AdapterTimeout", message: "time budget left for spawn is 999 ms, less than 1000 ms", beforeCreation: true },
    });
    expect(calls(r, "spawn")).toHaveLength(0);
  });

  it("бюджет 1000 мс после предпроверки: вызов spawn происходит", async () => {
    const r = await run({
      name: "lit 1000",
      call: "spawn",
      request: request({ parentThreadId: "parent" }),
      options: { timeoutMs: 1001 },
      script: { get: { parent: ["ok"] }, advance: { parent: 1 } },
    });
    expect(calls(r, "spawn")).toHaveLength(1);
  });

  it("провайдер не поддержан: отказ до создания, spawn не вызывается", async () => {
    const r = await run({
      name: "lit provider",
      call: "spawn",
      request: request({ environment: { type: "provider" } }),
      options: { timeoutMs: 1001 },
      script: {},
    });
    expect(r.result).toMatchObject({
      ok: false,
      error: { code: "AdapterUnsupported", message: "environment variant is not supported: provider", beforeCreation: true },
    });
    expect(calls(r, "spawn")).toHaveLength(0);
  });
});
