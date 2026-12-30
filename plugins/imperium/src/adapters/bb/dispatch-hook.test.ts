// P3C-03: необязательный хук `message.dispatch` (ADR-0004 B6, T009 п.3). Хук выключен по умолчанию и никогда не бросает.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeHostEvents } from "../../../tests/support/fake-events.ts";
import { registerDispatchHook, type DispatchDecider } from "./dispatch-hook.ts";

const PROCEED = { action: "proceed" };

function setup(over: { enable?: boolean | undefined; decide?: DispatchDecider; timeoutMs?: number; refuse?: boolean } = {}) {
  const host = createFakeHostEvents(over.refuse ? { refuseHooks: ["message.dispatch"] } : {});
  const logged: string[] = [];
  const result = registerDispatchHook({
    hooks: host.hooks,
    enableDispatchHook: over.enable,
    log: (l) => logged.push(l),
    ...(over.decide ? { decide: over.decide } : {}),
    ...(over.timeoutMs !== undefined ? { timeoutMs: over.timeoutMs } : {}),
  });
  return { host, logged, result };
}

describe("регистрация хука", () => {
  it("(3) по умолчанию не зарегистрирован: у двойника ноль регистраций; флаг false и отсутствие флага — то же", () => {
    for (const enable of [undefined, false]) {
      const { host, result } = setup({ enable });
      expect(host.registrations.hooks()).toEqual([]);
      expect(result).toEqual({ registered: false });
    }
  });

  it("при enableDispatchHook=true регистрируется один раз под именем message.dispatch", () => {
    const { host, result } = setup({ enable: true });
    expect(host.registrations.hooks()).toEqual(["message.dispatch"]);
    expect(result).toEqual({ registered: true });
  });

  it("негатив: только литерал true включает хук (строка «true», 1 — нет)", () => {
    for (const enable of ["true", 1] as const) {
      const { host } = setup({ enable: enable as never });
      expect(host.registrations.hooks()).toEqual([]);
    }
  });

  it("негатив: хост не принял имя хука — не бросает, хук не включён, причина в журнале", () => {
    const { result, logged } = setup({ enable: true, refuse: true });
    expect(result).toEqual({ registered: false });
    expect(logged).toEqual(["dispatch hook not registered: unknown hook name: message.dispatch"]);
  });

  it("негатив: у хоста нет experimental_hooks — не бросает, хук не включён", () => {
    const logged: string[] = [];
    expect(registerDispatchHook({ hooks: undefined, enableDispatchHook: true, log: (l) => logged.push(l) })).toEqual({ registered: false });
    expect(logged).toEqual(["dispatch hook not registered: host has no experimental_hooks"]);
  });
});

describe("решение хука", () => {
  it("без своей логики хук отвечает {action:'proceed'}", async () => {
    const { host } = setup({ enable: true });
    expect(await host.askHook("message.dispatch", {})).toEqual(PROCEED);
  });

  it("(4) исключение внутри логики → литерал {action:'proceed'}, не исключение; запись в журнал", async () => {
    const { host, logged } = setup({
      enable: true,
      decide: () => {
        throw new Error("boom");
      },
    });
    expect(await host.askHook("message.dispatch", {})).toEqual(PROCEED);
    expect(logged).toEqual(["dispatch hook failed, proceeding: boom"]);
  });

  it("отклонённое обещание логики → proceed", async () => {
    const { host, logged } = setup({ enable: true, decide: () => Promise.reject(new Error("later")) });
    expect(await host.askHook("message.dispatch", {})).toEqual(PROCEED);
    expect(logged).toEqual(["dispatch hook failed, proceeding: later"]);
  });

  it("исключение не-Error значением тоже даёт proceed", async () => {
    const { host } = setup({
      enable: true,
      decide: () => {
        throw "plain string";
      },
    });
    expect(await host.askHook("message.dispatch", {})).toEqual(PROCEED);
  });

  it("негатив: неверная форма решения (T009 п.3 ломает все spawn) заменяется на proceed", async () => {
    const bad: unknown[] = [
      undefined, null, "proceed", 1, [], {}, { action: "stop" }, { action: "wait" }, { action: "wait", reason: "" },
      { action: "wait", reason: 5 }, { action: "wait", reason: "x", recheckAt: "1" }, { action: "wait", reason: "x", recheckAt: Number.NaN },
      { action: "reject" }, { action: "reject", message: "" }, { action: "reject", message: 7 },
    ];
    for (const value of bad) {
      const { host, logged } = setup({ enable: true, decide: () => value as never });
      expect(await host.askHook("message.dispatch", {}), JSON.stringify(value) ?? "undefined").toEqual(PROCEED);
      expect(logged).toEqual(["dispatch hook returned an invalid decision, proceeding"]);
    }
  });

  it("верные решения проходят без изменений; лишние поля отбрасываются", async () => {
    const cases: Array<[unknown, unknown]> = [
      [{ action: "proceed", junk: 1 }, { action: "proceed" }],
      [{ action: "wait", reason: "limit", recheckAt: 5000 }, { action: "wait", reason: "limit", recheckAt: 5000 }],
      [{ action: "wait", reason: "limit", recheckAt: null }, { action: "wait", reason: "limit", recheckAt: null }],
      [{ action: "wait", reason: "limit" }, { action: "wait", reason: "limit" }],
      [{ action: "reject", message: "нельзя", extra: true }, { action: "reject", message: "нельзя" }],
    ];
    for (const [given, expected] of cases) {
      const { host, logged } = setup({ enable: true, decide: () => given as never });
      expect(await host.askHook("message.dispatch", {})).toEqual(expected);
      expect(logged).toEqual([]);
    }
  });

  it("логика, не уложившаяся в таймаут, → proceed; запись в журнал", async () => {
    const { host, logged } = setup({ enable: true, timeoutMs: 20, decide: () => new Promise(() => undefined) });
    expect(await host.askHook("message.dispatch", {})).toEqual(PROCEED);
    expect(logged).toEqual(["dispatch hook timed out after 20 ms, proceeding"]);
  });

  it("быстрая логика не оставляет сработавшего таймера (решение возвращается, журнал пуст)", async () => {
    const { host, logged } = setup({ enable: true, timeoutMs: 20, decide: () => ({ action: "reject", message: "m" }) });
    expect(await host.askHook("message.dispatch", {})).toEqual({ action: "reject", message: "m" });
    await new Promise((r) => setTimeout(r, 40));
    expect(logged).toEqual([]);
  });
});

describe("R-01: хук тотален — ровно {action:'proceed'} при любом сбое внутри себя", () => {
  const nullProto = (): unknown => Object.create(null);
  const badToString = { toString: () => { throw new Error("toString down"); } };
  const throwers: Array<[string, unknown]> = [
    ["null", null], ["undefined", undefined], ["число", 7], ["строка", "x"], ["объект без прототипа", nullProto()],
    ["объект с бросающим toString", badToString],
    ["Symbol", Symbol("s")],
  ];
  for (const [label, thrown] of throwers) {
    it(`логика бросает ${label} → proceed, не отклонение`, async () => {
      const { host } = setup({ enable: true, decide: () => { throw thrown; } });
      await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
    });
    it(`логика отклоняет обещание ${label} → proceed`, async () => {
      const { host } = setup({ enable: true, decide: () => Promise.reject(thrown) });
      await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
    });
  }

  it("бросающий журнал при броске логики не ломает ответ", async () => {
    const host = createFakeHostEvents();
    registerDispatchHook({ hooks: host.hooks, enableDispatchHook: true, log: () => { throw new Error("log down"); }, decide: () => { throw new Error("x"); } });
    await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
  });

  it("бросающий журнал при неверной форме решения не ломает ответ", async () => {
    const host = createFakeHostEvents();
    registerDispatchHook({ hooks: host.hooks, enableDispatchHook: true, log: () => { throw new Error("log down"); }, decide: () => ({ action: "stop" }) });
    await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
  });

  it("бросающий журнал при таймауте не ломает ответ", async () => {
    const host = createFakeHostEvents();
    registerDispatchHook({ hooks: host.hooks, enableDispatchHook: true, timeoutMs: 10, log: () => { throw new Error("log down"); }, decide: () => new Promise(() => undefined) });
    await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
  });

  it("решение с геттером, бросающим значение без прототипа → proceed", async () => {
    const decision = { get action(): string { throw Object.create(null); } };
    const { host } = setup({ enable: true, decide: () => decision });
    await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
  });

  it("решение — thenable с бросающим then → proceed", async () => {
    const thenable = { then(): never { throw Object.create(null); } };
    const { host } = setup({ enable: true, decide: () => thenable });
    await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
  });

  it("журнал при броске без строкового представления получает запасной текст", async () => {
    const { host, logged } = setup({ enable: true, decide: () => { throw Object.create(null); } });
    await host.askHook("message.dispatch", {});
    expect(logged).toEqual(["dispatch hook failed, proceeding: unprintable error"]);
  });

  it("регистрация при отказе хоста с значением без прототипа не бросает", () => {
    const logged: string[] = [];
    const hooks = { on(): void { throw Object.create(null); } };
    expect(registerDispatchHook({ hooks, enableDispatchHook: true, log: (l) => logged.push(l) })).toEqual({ registered: false });
    expect(logged).toEqual(["dispatch hook not registered: unprintable error"]);
  });

  it("ответ — каждый раз новый объект (хост не может испортить общий)", async () => {
    const { host } = setup({ enable: true });
    const a = await host.askHook("message.dispatch", {});
    const b = await host.askHook("message.dispatch", {});
    expect(a).not.toBe(b);
  });
});

describe("F-1: асинхронный журнал, отклоняющий обещание, не даёт unhandledRejection", () => {
  it("хук: async log отклоняется — процесс не получает unhandledRejection, ответ proceed", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => void unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const host = createFakeHostEvents();
      registerDispatchHook({
        hooks: host.hooks, enableDispatchHook: true, log: async () => { throw new Error("async log down"); },
        decide: () => { throw new Error("x"); },
      });
      await expect(host.askHook("message.dispatch", {})).resolves.toEqual(PROCEED);
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", listener);
    }
  });
});

describe("F-2: timeoutMs хука ограничен 0 < t < 10000, иначе 8000", () => {
  afterEach(() => vi.useRealTimers());
  const cases: Array<[number, number]> = [[0, 8000], [1, 1], [9999, 9999], [10000, 8000], [-5, 8000], [Number.NaN, 8000], [Number.POSITIVE_INFINITY, 8000]];
  for (const [given, effective] of cases) {
    it(`timeoutMs=${given} → ${effective} мс`, async () => {
      vi.useFakeTimers();
      const { host, logged } = setup({ enable: true, timeoutMs: given, decide: () => new Promise(() => undefined) });
      const answer = host.askHook("message.dispatch", {});
      await vi.advanceTimersByTimeAsync(effective - 1);
      expect(logged).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await expect(answer).resolves.toEqual(PROCEED);
      expect(logged).toEqual([`dispatch hook timed out after ${effective} ms, proceeding`]);
    });
  }
});

describe("D-3: умолчание таймаута — 8000 мс", () => {
  afterEach(() => vi.useRealTimers());
  it("без timeoutMs хук отвечает proceed ровно на 8000-й мс, не раньше", async () => {
    vi.useFakeTimers();
    const { host, logged } = setup({ enable: true, decide: () => new Promise(() => undefined) });
    const answer = host.askHook("message.dispatch", {});
    await vi.advanceTimersByTimeAsync(7999);
    expect(logged).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await expect(answer).resolves.toEqual(PROCEED);
    expect(logged).toEqual(["dispatch hook timed out after 8000 ms, proceeding"]);
  });
});
