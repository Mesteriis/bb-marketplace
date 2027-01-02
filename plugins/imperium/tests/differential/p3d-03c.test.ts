// Эталон снят из 7e75a24 тем же тестом. Сценарии с изменённым контрактом
// (конфликт повторного spawn и независимые блоки send) проверяет reconcile-matrix.
// D1378: пять чтений outbox получили kind и dedupe_key. Сравнение с a1f680e23 подтвердило, что уборка
// сохранила исходы, все строки outbox, число событий и порядок SQL и обращений к BB в шести сценариях.
// Надзор за отдельными задачами: в send и release прежняя проверка состояния читает ключ намерения.
// По сравнению с bacb10447 убран отдельный запрос паузы для обычного сообщения. Исходы, строки outbox,
// число событий и порядок остальных обращений сверены во всех шести сценариях.
import { afterEach, expect, it } from "vitest";
import { createHarness, HASH, META, type Harness } from "../support/dispatch-harness.ts";
import { bindObservedThread, registerDispatch } from "../../src/core/orchestration/dispatch/registry.ts";
import { reconcile } from "../../src/core/orchestration/dispatch/reconcile.ts";
import { reconcileSend } from "../../src/core/orchestration/dispatch/message-correlation.ts";

let h: Harness;
afterEach(() => h.close());

function observeWrites() {
  const effects: string[] = [];
  const run = h.st.port.run.bind(h.st.port);
  h.st.port.run = (sql, args) => {
    const result = run(sql, args);
    const op = sql.trim().match(/^(?:INSERT(?: OR \w+)? INTO|UPDATE|DELETE FROM) (\w+)/i);
    if (op && result.changes) effects.push(op[0]);
    return result;
  };
  return effects;
}

function resultOf(result: Awaited<ReturnType<typeof reconcile | typeof registerDispatch | typeof bindObservedThread | typeof reconcileSend>>) {
  return result.ok ? result.value : result.error;
}

it("registerDispatch и bindObservedThread сохраняют приоритет отказов при сочетаниях неверных входов", async () => {
  h = createHarness();
  const threadId = await h.loseResponse();
  const effects = observeWrites();
  // Запоминаем обращения при проверке предусловий до успешной привязки:
  // после неё карточка требует дополнительных чтений отметок и вопросов.
  const reads: string[] = [];
  const get = h.st.port.get.bind(h.st.port);
  h.st.port.get = (sql, params) => {
    reads.push(sql);
    return get(sql, params);
  };
  const registration = [];
  const binding = [];
  for (let mask = 0; mask < 16; mask++) {
    registration.push(resultOf(registerDispatch(h.deps, {
      ...META, side: "executor", correlationId: "cr1", fenceEpoch: 3, fenceAttempt: 1,
      payloadHash: mask & 1 ? "bad" : HASH, epoch: mask & 2 ? -1 : 3,
      attemptId: mask & 4 ? "" : "at1", dispatchId: mask & 8 ? "" : "d1",
    })));
  }
  for (let mask = 31; mask >= 0; mask--) {
    if (mask === 0) h.st.port.get = get;
    binding.push(resultOf(bindObservedThread(h.deps, {
      dispatchId: mask & 1 ? "missing" : "d1", threadNodeId: mask & 2 ? "other" : "n1",
      threadId: mask & 4 ? "" : threadId, threadProjectId: mask & 8 ? "other" : "p1",
      threadMetadata: mask & 16 ? { state: "absent" } : { state: "dispatch", value: META }, source: "event",
    })));
  }
  expect({ registration, binding, reads, effects }).toMatchSnapshot();
});

it.each(["retry", "denied", "present", "send-present", "send-retry"])("порядок эффектов и ответы сверки: %s", async mode => {
  h = createHarness({ sideEffecting: mode === "denied" });
  const effects = observeWrites();
  const results: unknown[] = [];
  const go = async () => results.push(resultOf(await reconcile(h.deps, "d1")));
  results.push(resultOf(await reconcile(h.deps, "missing")), resultOf(await reconcileSend(h.deps, "missing")));
  if (mode === "retry" || mode === "denied") {
    await h.hang();
    await go();
    h.fake.clock.advance(29999);
    await go();
    h.fake.clock.advance(1);
    await go();
  } else {
    const threadId = await h.loseResponse();
    await go();
    if (mode !== "present") {
      h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
      results.push(resultOf(await reconcileSend(h.deps, "A")));
      if (mode === "send-present") await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:A⟧" });
      h.fake.clock.advance(30000);
      results.push(resultOf(await reconcileSend(h.deps, "A")));
    }
  }
  expect({ results, effects, host: h.fake.calls.map(call => call.method), events: h.sql("SELECT action,result FROM event ORDER BY seq") }).toMatchSnapshot();
});

import { readFileSync } from "node:fs";
import { vi } from "vitest";

// Один хронологический журнал. Включает и запросы без затронутых строк,
// границы транзакций, аргументы вызовов хоста и отказы SQLite.
function tracePorts() {
  const calls: unknown[] = [];
  function record(target: object, key: string) {
    const method = Reflect.get(target, key).bind(target);
    vi.spyOn(target as Record<string, (...args: unknown[]) => unknown>, key).mockImplementation((...args: unknown[]) => {
      calls.push([key, ...(key === "transaction" ? [] : args)]);
      try {
        return method(...args);
      } catch (error) {
        calls.push(["throw", key, String(error)]);
        throw error;
      }
    });
  }
  for (const key of ["get", "all", "run", "transaction"]) record(h.st.port, key);
  for (const key of ["listThreads", "getThread", "listThreadEvents", "listQueuedMessages"]) record(h.threads, key);
  return calls;
}

async function portScenario(mode: string) {
  h = createHarness({ sideEffecting: mode === "denied" });
  const threadId = await h.loseResponse();
  const go = () => reconcile(h.deps, "d1");
  if (mode === "send" || mode === "release") {
    await go();
    h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
    if (mode === "release") h.st.port.run("CREATE TRIGGER refuse BEFORE UPDATE ON outbox WHEN NEW.state='pending' BEGIN SELECT RAISE(ABORT,'release failed'); END");
  }
  if (mode === "retry" || mode === "denied") h.threads.listThreads = async () => ({ ok: true, value: [] });
  const calls = tracePorts();
  if (mode === "registry") {
    for (const epoch of [-1, 3]) {
      calls.push(registerDispatch(h.deps, { ...META, epoch, side: "executor", correlationId: "cr1", fenceEpoch: 3, fenceAttempt: 1 }));
      calls.push(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId, threadMetadata: { state: "dispatch", value: { ...META, epoch } }, threadProjectId: "p1", source: "event" }));
    }
  } else {
    const action = mode === "send" || mode === "release" ? () => reconcileSend(h.deps, "A") : go;
    calls.push(await action());
    h.fake.clock.advance(30000);
    calls.push(await action());
  }
  return JSON.parse(JSON.stringify(calls)) as unknown[];
}

// Перестановки уже записанных обращений. Индексы идут после поправок к исходному журналу.
const PORT_ORDER: Partial<Record<string, readonly (readonly [number, number])[]>> = {
  registry: [[29, 23]], // Вопрос о несовпадении хоста закрывается до проверки оживления.
  present: [
    [45, 38], // Намерение пуска читается до проверки оживления.
    [47, 46], [50, 48], // До записи наблюдения модели прочитаны диспетчер и прежний факт.
    [80, 79], [105, 103], // При сверке сначала читаются открытый вопрос и намерение остановки.
  ],
};

it.each(["registry", "present", "retry", "denied", "send", "release"])("T577 журнал портов %s", async mode => {
  const actual = await portScenario(mode);
  const base = JSON.parse(readFileSync(new URL("./p3d-03c.golden.json", import.meta.url), "utf8"));
  // Изменения 6а–6в: независимые отметки и повторное чтение в транзакции,
  // квалифицированные ссылки и откат release. Индексы относятся к журналу базы.
  // D881: перед повтором отправки читаются приписка, попытки треда и их остановка (send, release).
  // P3D-10: привязка треда активирует принятое назначение — ещё одно обращение в registry и present (первые в своих списках).
  // P3D-11: совпавшая модель в present пишет положительный факт — чтение прежнего факта и запись события.
  // Снимок роли: перед активацией назначения при привязке читается закреплённая роль попытки (registry и present).
  // P3D-03g: привязка проверяет потерянный пуск и возвращает попытку в dispatching, чтение треда — только проверяет (тоже первыми).
  const changes = JSON.parse(readFileSync(new URL("./p3d-03c.changes.json", import.meta.url), "utf8"));
  const expected: unknown[] = [...base[mode]];
  for (const change of changes[mode].reverse()) expected.splice(change.start, change.remove, ...change.insert);
  for (const [from, to] of PORT_ORDER[mode] ?? []) expected.splice(to, 0, ...expected.splice(from, 1));
  // T1588: сверяем завершение остановки и право закрыть старую попытку.
  if (mode === "present") {
    for (const change of changes.presentAfterOrdering.toReversed()) expected.splice(change.start, change.remove, ...change.insert);
  }
  expect(actual.filter(entry => !Array.isArray(entry))).toEqual(base[mode].filter((entry: unknown) => !Array.isArray(entry)));
  expect(actual).toEqual(expected);
});
