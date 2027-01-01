import { expect, it, vi } from "vitest";
import type { CommandRun } from "../../core/ports/file-check.ts";
import { commandHost, runSteady } from "./check-commands.ts";

const run = (exitCode: number | null, more: Partial<CommandRun> = {}): CommandRun => ({ command: "npm test", exitCode, timedOut: false, tail: "вывод", durationMs: 100, ...more });
const digest = (...names: string[]) => ({ tool: "vitest", unit: "tests" as const, passed: 1, failed: names.length, skipped: 0, warnings: null,
  failures: names.map(name => ({ name, text: "срок" })), more: [], hidden: 0, lines: 1 });
async function result(...runs: CommandRun[]) {
  const call = vi.fn<() => Promise<CommandRun>>();
  for (const one of runs) call.mockResolvedValueOnce(one);
  return { done: await runSteady({ run: call }, "h", "/copy", "npm test", "a"), calls: call.mock.calls.length };
}

it("прошедшая команда запускается один раз", async () => {
  expect(await result(run(0))).toEqual({ done: run(0), calls: 1 });
});

it("сорвавшаяся команда, прошедшая со второго раза, засчитана с пометкой о нестабильности", async () => {
  const { done, calls } = await result(run(1, { digest: digest("LogsView > renders rows") }), run(0));
  expect(calls).toBe(2);
  expect(done).toMatchObject({ exitCode: 0, durationMs: 200,
    tail: "Нестабильная проверка: первый запуск упал с кодом 1 (LogsView > renders rows), повтор прошёл.\nвывод" });
});

it("упавшая дважды отвечает вторым запуском", async () => {
  expect(await result(run(1, { tail: "первый" }), run(2, { tail: "второй" }))).toEqual({ done: run(2, { tail: "второй", durationMs: 200 }), calls: 2 });
});

it.each([
  ["снята по сроку", run(null, { timedOut: true })], ["не запустилась", run(null)], ["программы нет", run(127, { missing: true })],
])("%s — повтора нет", async (_name, first) => {
  expect(await result(first)).toEqual({ done: first, calls: 1 });
});

it("повтор не состоялся — остаётся первый отказ", async () => {
  expect((await result(run(1, { tail: "первый" }), run(null))).done).toEqual(run(1, { tail: "первый" }));
});


it("новое падение первого запуска остаётся в результате повтора", async () => {
  const confirmed = (...names: string[]) => ({ ...digest(...names), comparisonVersion: 2 as const, testFailures: names });
  const a = "api.test.ts > retries after 503", b = "api.test.ts > reads response";
  const { done } = await result(run(1, { digest: confirmed(a) }), run(1, { digest: confirmed(b) }));
  expect(done.digest?.testFailures).toEqual(["api.test.ts > retries after 503", "api.test.ts > reads response"]);
});

it("не использует имена повтора, когда вывод первого запуска неоднозначен", async () => {
  const name = "api.test.ts > reads response";
  const { done } = await result(run(1), run(1, { digest: { ...digest(name), comparisonVersion: 2, testFailures: [name] } }));
  expect(done.digest?.testFailures).toBeUndefined();
});

it("не теряет имя нового падения, когда повтор остановился на сборке", async () => {
  const name = "api.test.ts > retries after 503";
  const { done } = await result(run(1, { digest: { ...digest(name), comparisonVersion: 2, testFailures: [name] } }),
    run(2, { tail: "Сборка остановилась" }));
  expect(done).toMatchObject({ exitCode: 2, tail: "Сборка остановилась\n\nПервый запуск\napi.test.ts > retries after 503" });
  expect(done.digest?.testFailures).toBeUndefined();
});

it("после перезапуска срок включает по два запуска каждой команды", async () => {
  const call = vi.fn(async () => ({ runs: [] }));
  const host = commandHost({ experimental_client: () => ({ call }) } as never, 600_000);
  await host.retry("h", "/copy", "a".repeat(40), ["npm test", "npm run lint"], "a");
  expect(call).toHaveBeenCalledWith("retryCheckCommands", expect.any(Object), { hostId: "h", timeoutMs: 2_760_000 });
});
