// QD-09 (T1316): эталон поведения до и после разбора сложности classifyHostError (dto-mapping.ts) и normalize
// (dispatch-hook.ts). Закрытые части проверяются только через публичные точки входа: classifyHostError и
// registerDispatchHook (хук `message.dispatch`, который отвечает через normalize). Экспорт ради теста не добавляется.
// Эталон tests/differential/qd-09.golden.json снят на базе до правок; QD09_RECORD=1 переснимает его (только на базе).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { classifyHostError, type HostErrorContext } from "../../src/adapters/bb/dto-mapping.ts";
import { registerDispatchHook } from "../../src/adapters/bb/dispatch-hook.ts";

const GOLDEN = fileURLToPath(new URL("./qd-09.golden.json", import.meta.url));
const recording = process.env["QD09_RECORD"] === "1";

const CONTEXTS: Array<{ key: string; ctx: HostErrorContext }> = [
  { key: "write-spawn", ctx: { mutating: true, op: "spawn" } },
  { key: "read-spawn", ctx: { mutating: false, op: "spawn" } },
  { key: "write-thread", ctx: { mutating: true, op: "thread" } },
  { key: "read-thread", ctx: { mutating: false, op: "thread" } },
];

// Ошибки хоста: все ветви classifyHostError (502 dispatch, 408, 501, 400, 404 route, 404 thread, прочие 4xx,
// неизвестный статус, сырой текст) и разные сочетания status/code/body/message.
const ERRORS: Array<{ name: string; error: unknown }> = [
  { name: "502-dispatch-code", error: { status: 502, code: "dispatch_hook_failed", body: "тело", message: "m" } },
  { name: "502-dispatch-body", error: { status: 502, body: "x dispatch_hook_failed y" } },
  { name: "502-plain", error: { status: 502, body: "упал", message: "down" } },
  { name: "408", error: { status: 408, message: "timeout" } },
  { name: "501-body", error: { status: 501, body: "нет метода" } },
  { name: "400-code", error: { status: 400, code: "bad_field", body: "b" } },
  { name: "400-nocode", error: { status: 400, message: "плохо" } },
  { name: "404-route", error: { status: 404, code: "route_not_found", body: "r" } },
  { name: "404-notfound", error: { status: 404, code: "not_found", body: "n" } },
  { name: "403-code", error: { status: 403, code: "forbidden", body: "f" } },
  { name: "422-nocode", error: { status: 422, message: "bad" } },
  { name: "500", error: { status: 500, body: "внутренняя", message: "ошибка" } },
  { name: "503", error: { status: 503, message: "недоступен" } },
  { name: "status-string", error: { status: "502", code: "dispatch_hook_failed" } },
  { name: "status-zero", error: { status: 0, message: "ноль" } },
  { name: "error-instance", error: new Error("сеть пропала") },
  { name: "error-no-status", error: { code: "x", message: "без статуса" } },
  { name: "message-not-string", error: { status: 500, message: 7 } },
  { name: "string", error: "boom" },
  { name: "null", error: null },
  { name: "undefined", error: undefined },
  { name: "number", error: 42 },
  { name: "body-null-text", error: { status: 409, body: null, message: "конфликт" } },
  { name: "399-boundary", error: { status: 399, message: "сбой 399" } },
  { name: "300-boundary", error: { status: 300, message: "сбой 300" } },
  { name: "499-boundary", error: { status: 499, message: "сбой 499" } },
  { name: "500-dispatch-code", error: { status: 500, code: "dispatch_hook_failed", message: "сбой 500" } },
  { name: "empty-body", error: { status: 404, code: "route_not_found", body: "" } },
];

describe("QD-09 · classifyHostError: эталон", () => {
  for (const { name, error } of ERRORS) {
    for (const { key, ctx } of CONTEXTS) {
      it(`${name} | ${key}`, () => {
        const actual = classifyHostError(error, ctx);
        recordCase(`classify|${name}|${key}`, actual);
        expect(norm(actual)).toEqual(golden()[`classify|${name}|${key}`]);
      });
    }
  }

  it("порядок обращений к полям ошибки: status, code, body, message (фиксируется для геттеров)", () => {
    const seen: string[] = [];
    const proxy = new Proxy({ status: 502, code: "dispatch_hook_failed", body: "b", message: "m" }, {
      get(target, key) {
        seen.push(String(key));
        return Reflect.get(target, key);
      },
    });
    classifyHostError(proxy, { mutating: true, op: "spawn" });
    recordCase("order|classify", seen);
    expect(norm(seen)).toEqual(golden()["order|classify"]);
  });
});

// Хук: регистрация, ответ через зарегистрированный обработчик и журнал — порядок событий и состояния.
interface HookRun {
  readonly registered: boolean;
  readonly events: string[];
  readonly log: string[];
  readonly decision: unknown;
}

async function runHook(
  decide: (() => unknown) | undefined,
  opts: { enable?: boolean | undefined; hooks?: "absent" | "throws" | "ok"; timeoutMs?: number } = {},
): Promise<HookRun> {
  const events: string[] = [];
  const log: string[] = [];
  let answer: ((context: unknown) => Promise<unknown>) | undefined;
  const hooks =
    opts.hooks === "absent"
      ? undefined
      : {
          on(name: string, fn: (context: unknown) => Promise<unknown>) {
            events.push(`on:${name}`);
            if (opts.hooks === "throws") throw new Error("на хосте нет подписки");
            answer = fn;
          },
        };
  const result = registerDispatchHook({
    hooks: hooks as never,
    enableDispatchHook: opts.enable === undefined ? true : opts.enable,
    log: (line) => log.push(line),
    decide: decide === undefined ? undefined : () => {
      events.push("decide");
      return decide();
    },
    ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
  });
  const decision = answer === undefined ? "no-answer" : await answer({ threadId: "t1" });
  return { registered: result.registered, events, log, decision };
}

const NEVER = (): Promise<unknown> => new Promise(() => undefined);

const HOOK_CASES: Array<{ name: string; decide: (() => unknown) | undefined; opts?: Parameters<typeof runHook>[1] }> = [
  { name: "proceed", decide: () => ({ action: "proceed" }) },
  { name: "proceed-extra", decide: () => ({ action: "proceed", extra: 1 }) },
  { name: "reject-ok", decide: () => ({ action: "reject", message: "нельзя" }) },
  { name: "reject-extra", decide: () => ({ action: "reject", message: "да", other: true }) },
  { name: "reject-empty", decide: () => ({ action: "reject", message: "" }) },
  { name: "reject-not-string", decide: () => ({ action: "reject", message: 5 }) },
  { name: "wait-recheck-zero", decide: () => ({ action: "wait", reason: "r", recheckAt: 0 }) },
  { name: "wait-no-recheck", decide: () => ({ action: "wait", reason: "занят" }) },
  { name: "wait-recheck-null", decide: () => ({ action: "wait", reason: "занят", recheckAt: null }) },
  { name: "wait-recheck-nan", decide: () => ({ action: "wait", reason: "r", recheckAt: Number.NaN }) },
  { name: "wait-recheck-infinity", decide: () => ({ action: "wait", reason: "r", recheckAt: Number.POSITIVE_INFINITY }) },
  { name: "wait-recheck-string", decide: () => ({ action: "wait", reason: "r", recheckAt: "5" }) },
  { name: "wait-recheck-fraction", decide: () => ({ action: "wait", reason: "r", recheckAt: 1.5 }) },
  { name: "wait-reason-empty", decide: () => ({ action: "wait", reason: "" }) },
  { name: "wait-reason-number", decide: () => ({ action: "wait", reason: 3 }) },
  { name: "wait-extra", decide: () => ({ action: "wait", reason: "r", recheckAt: 10, extra: "x" }) },
  { name: "unknown-action", decide: () => ({ action: "pause" }) },
  { name: "array", decide: () => [1, 2] },
  { name: "null", decide: () => null },
  { name: "undefined", decide: () => undefined },
  { name: "string", decide: () => "proceed" },
  { name: "throws", decide: () => { throw new Error("сбой логики"); } },
  { name: "async-wait", decide: () => Promise.resolve({ action: "wait", reason: "a", recheckAt: 3 }) },
  { name: "async-rejects", decide: () => Promise.reject(new Error("отказ промиса")) },
  { name: "async-null", decide: () => Promise.resolve(null) },
  { name: "timeout", decide: NEVER, opts: { timeoutMs: 20 } },
  { name: "disabled", decide: () => ({ action: "reject", message: "не должен вызываться" }), opts: { enable: false } },
  { name: "no-hooks", decide: () => ({ action: "proceed" }), opts: { hooks: "absent" } },
  { name: "on-throws", decide: () => ({ action: "proceed" }), opts: { hooks: "throws" } },
  { name: "default-decide", decide: undefined },
];

describe("QD-09 · normalize через registerDispatchHook: эталон", () => {
  for (const c of HOOK_CASES) {
    it(`хук: ${c.name}`, async () => {
      const run = await runHook(c.decide, c.opts);
      recordCase(`hook|${c.name}`, run);
      expect(norm(run)).toEqual(golden()[`hook|${c.name}`]);
    });
  }
});

// Порядок чтения свойств решения (QD п. 6): прокси записывает каждое обращение к полю, по порядку.
async function readOrder(values: Record<string, unknown>): Promise<{ order: string[]; decision: unknown }> {
  const order: string[] = [];
  const proxy = new Proxy(values, {
    get(target, key) {
      order.push(String(key));
      return Reflect.get(target, key);
    },
  });
  const run = await runHook(() => proxy);
  return { order, decision: run.decision };
}

const ORDER_CASES: Array<{ name: string; values: Record<string, unknown> }> = [
  { name: "proceed", values: { action: "proceed", message: "не читается" } },
  { name: "reject-ok", values: { action: "reject", message: "нельзя" } },
  { name: "reject-empty", values: { action: "reject", message: "" } },
  { name: "wait-recheck-zero", values: { action: "wait", reason: "r", recheckAt: 0 } },
  { name: "wait-no-recheck", values: { action: "wait", reason: "занят" } },
  { name: "wait-recheck-null", values: { action: "wait", reason: "занят", recheckAt: null } },
  { name: "wait-recheck-nan", values: { action: "wait", reason: "r", recheckAt: Number.NaN } },
  { name: "wait-reason-empty", values: { action: "wait", reason: "", recheckAt: 5 } },
  { name: "unknown-action", values: { action: "pause", reason: "r" } },
];

describe("QD-09 · порядок чтения свойств решения (normalize): эталон", () => {
  for (const c of ORDER_CASES) {
    it(`порядок чтений: ${c.name}`, async () => {
      const result = await readOrder(c.values);
      recordCase(`order|normalize|${c.name}`, result);
      expect(norm(result)).toEqual(golden()[`order|normalize|${c.name}`]);
    });
  }
});

/** Значение как JSON; ключ со значением undefined помечается, чтобы отличаться от отсутствующего ключа. */
describe("QD-09 · границы статусов и dispatch_hook_failed: литералы", () => {
  it("300 — не 4xx: запись — AdapterUnknownOutcome, чтение — AdapterUnavailable", () => {
    expect(classifyHostError({ status: 300, message: "сбой 300" }, { mutating: true, op: "spawn" })).toEqual({
      code: "AdapterUnknownOutcome", message: "outcome of the host call is unknown: сбой 300", originalDetail: "сбой 300",
    });
    expect(classifyHostError({ status: 300, message: "сбой 300" }, { mutating: false, op: "spawn" })).toEqual({
      code: "AdapterUnavailable", message: "host call failed: сбой 300", originalDetail: "сбой 300",
    });
  });
  it("499 — 4xx: AdapterRejected без reason, для записи и чтения одинаково", () => {
    for (const mutating of [true, false]) {
      expect(classifyHostError({ status: 499, message: "сбой 499" }, { mutating, op: "spawn" })).toEqual({
        code: "AdapterRejected", message: "host rejected the request: 499", originalDetail: "сбой 499",
      });
    }
  });
  it("500 с кодом dispatch_hook_failed — не отказ до создания: запись — AdapterUnknownOutcome, чтение — AdapterUnavailable", () => {
    const error = { status: 500, code: "dispatch_hook_failed", message: "сбой 500" };
    expect(classifyHostError(error, { mutating: true, op: "spawn" })).toEqual({
      code: "AdapterUnknownOutcome", message: "outcome of the host call is unknown: сбой 500", originalDetail: "сбой 500",
    });
    expect(classifyHostError(error, { mutating: false, op: "spawn" })).toEqual({
      code: "AdapterUnavailable", message: "host call failed: сбой 500", originalDetail: "сбой 500",
    });
  });
});

const norm = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null, (_key, v: unknown) => (v === undefined ? "__undefined__" : v)));

// Эталон: читается один раз; при QD09_RECORD=1 переписывается (делается только на базе до правок).
const cases: Record<string, unknown> = {};
function recordCase(key: string, value: unknown): void {
  cases[key] = norm(value);
}
let cached: Record<string, unknown> | undefined;
function golden(): Record<string, unknown> {
  if (recording) return cases;
  cached ??= existsSync(GOLDEN) ? (JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, unknown>) : {};
  return cached;
}

afterAll(() => {
  if (recording) writeFileSync(GOLDEN, `${JSON.stringify(cases, null, 2)}\n`);
});
