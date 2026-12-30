// QD-11: сравнение старой и новой версии `createFakeHostEvents` (tests/support/fake-events.ts) на общем наборе входов
// (qd-11.cases.ts). Эталон qd-11.golden.json записан с базы 32b0eb9e4 до правок. Литералы ниже — из карточки QD-11;
// при расхождении с эталоном прав эталон, расхождение называется в отчёте.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createFakeHostEvents } from "../support/fake-events.ts";
import { SEQUENCES, runCase, type Recorded } from "./qd-11.cases.ts";

const golden = JSON.parse(readFileSync(new URL("./qd-11.golden.json", import.meta.url), "utf8")) as Recorded[];
const byName = new Map(golden.map((g) => [g.name, g]));

describe("QD-11: сравнение с эталоном базы 32b0eb9e4", () => {
  it("набор входов совпадает с эталоном по именам и порядку", () => {
    expect(SEQUENCES.map(({ cfg, seq }) => `cfg=${cfg} ops=${seq.join(">") || "-"}`)).toEqual(golden.map((g) => g.name));
  });

  it.each(SEQUENCES.map(({ cfg, seq }) => [`cfg=${cfg} ops=${seq.join(">") || "-"}`, cfg, seq] as const))("%s", async (name, cfg, seq) => {
    expect(await runCase(cfg, seq)).toEqual(byName.get(name));
  });
});

describe("QD-11: литералы карточки", () => {
  it("до регистрации: emit и emitSync — 0, askHook — undefined", async () => {
    const host = createFakeHostEvents();
    expect(await host.emit("E", 1)).toBe(0);
    expect(host.emitSync("E", 1)).toBe(0);
    expect(await host.askHook("H", {})).toBeUndefined();
  });

  it("пустые настройки: журнал E,E,mark,H,H; emit и emitSync вызывают оба по 7/8; askHook — 3, второй не вызван", async () => {
    const host = createFakeHostEvents();
    const seen: unknown[] = [];
    host.events.on("E", (p: unknown) => seen.push(["a", p]));
    host.events.on("E", (p: unknown) => seen.push(["b", p]));
    host.mark("M");
    host.hooks.on("H", (c: unknown) => (seen.push(["h1", c]), 3));
    host.hooks.on("H", () => (seen.push(["h2"]), 4));
    expect(host.log).toEqual([
      { kind: "event", name: "E" },
      { kind: "event", name: "E" },
      { kind: "mark", name: "M" },
      { kind: "hook", name: "H" },
      { kind: "hook", name: "H" },
    ]);
    expect(await host.emit("E", 7)).toBe(2);
    expect(host.emitSync("E", 8)).toBe(2);
    expect(await host.askHook("H", { c: 1 })).toBe(3);
    expect(seen).toEqual([
      ["a", 7],
      ["b", 7],
      ["a", 8],
      ["b", 8],
      ["h1", { c: 1 }],
    ]);
  });

  it("выгрузка оставляет журнал; следующая доставка даёт 0; повторная подписка работает", async () => {
    const host = createFakeHostEvents();
    const seen: unknown[] = [];
    host.events.on("E", () => seen.push("old"));
    host.hooks.on("H", () => 1);
    host.unloadPlugin();
    expect(host.log).toHaveLength(2);
    expect(await host.emit("E", 1)).toBe(0);
    expect(host.emitSync("E", 1)).toBe(0);
    expect(await host.askHook("H", {})).toBeUndefined();
    host.events.on("E", () => seen.push("new"));
    expect(await host.emit("E", 1)).toBe(1);
    expect(seen).toEqual(["new"]);
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])("отказы: refuseE=%s refuseH=%s — отказ до записи, текст с именем", (refuseE, refuseH) => {
    const host = createFakeHostEvents({ refuseEvents: refuseE ? ["E"] : [], refuseHooks: refuseH ? ["H"] : [] });
    const before = host.log.length;
    if (refuseE) {
      expect(() => host.events.on("E", () => undefined)).toThrow("unknown event name: E");
    } else {
      host.events.on("E", () => undefined);
    }
    if (refuseH) {
      expect(() => host.hooks.on("H", () => undefined)).toThrow("unknown hook name: H");
    } else {
      host.hooks.on("H", () => undefined);
    }
    expect(host.log.length).toBe(before + (refuseE ? 0 : 1) + (refuseH ? 0 : 1));
  });

  it("сбой первого обработчика прерывает доставку: второй не вызван", async () => {
    const host = createFakeHostEvents();
    const second: unknown[] = [];
    host.events.on("E", () => {
      throw new Error("first");
    });
    host.events.on("E", () => second.push("called"));
    await expect(host.emit("E", 1)).rejects.toThrow("first");
    expect(() => host.emitSync("E", 1)).toThrow("first");
    expect(second).toEqual([]);
  });
});

describe("QD-11: доставка событий — ожидание по очереди и список подписчиков", () => {
  const tick = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  it("emit ждёт обработчики по очереди: второй стартует после конца первого", async () => {
    const host = createFakeHostEvents();
    const trace: string[] = [];
    host.events.on("E", async () => {
      trace.push("a-start");
      await tick(5);
      trace.push("a-end");
    });
    host.events.on("E", async () => {
      trace.push("b-start");
      trace.push("b-end");
    });
    expect(await host.emit("E", 1)).toBe(2);
    expect(trace).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("асинхронный отказ обработчика уходит в emit и прерывает доставку", async () => {
    const host = createFakeHostEvents();
    const second: string[] = [];
    host.events.on("E", async () => {
      await tick(1);
      throw new Error("late");
    });
    host.events.on("E", () => {
      second.push("called");
    });
    await expect(host.emit("E", 1)).rejects.toThrow("late");
    expect(second).toEqual([]);
  });

  it("подписка, добавленная во время доставки, в её список не входит; со следующей доставкой — входит", async () => {
    const host = createFakeHostEvents();
    const seen: string[] = [];
    host.events.on("E", () => {
      seen.push("a");
      host.events.on("E", () => {
        seen.push("late");
      });
    });
    expect(await host.emit("E", 1)).toBe(1);
    expect(seen).toEqual(["a"]);
    expect(await host.emit("E", 1)).toBe(2);
    expect(seen).toEqual(["a", "a", "late"]);
  });
});
