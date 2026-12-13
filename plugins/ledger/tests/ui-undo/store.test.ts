// «Отмена вместо подтверждений» (docs/specs/2026-12-13-ui-undo-design.md): the one offer to take a quick action back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createUndo, undoWindowMs } from "../../src/ui/kit/undo.ts";

function clock() {
  const timers: { at: number; run(): void; gone: boolean }[] = [];
  let now = 0;
  return {
    timers: { after(run: () => void, ms: number) { const timer = { at: now + ms, run, gone: false }; timers.push(timer); return () => { timer.gone = true; }; } },
    pass(ms: number) { now += ms; for (const timer of timers.filter(row => !row.gone && row.at <= now)) { timer.gone = true; timer.run(); } },
  };
}

test("an offer stands for ten seconds, then goes", () => {
  const time = clock();
  const undo = createUndo(time.timers);
  assert.equal(undoWindowMs, 10_000);
  undo.offer({ text: "Перевод подтверждён.", undo: async () => undefined });
  assert.equal(undo.current()?.text, "Перевод подтверждён.");
  time.pass(9_999);
  assert.equal(undo.current()?.text, "Перевод подтверждён.");
  time.pass(1);
  assert.equal(undo.current(), null);
});

test("«Отменить» runs the way back once and says so; a newer offer replaces the older one", async () => {
  const time = clock();
  const undo = createUndo(time.timers);
  const ran: string[] = [];
  undo.offer({ text: "Пара отклонена.", undo: async () => { ran.push("first"); } });
  undo.offer({ text: "Перевод подтверждён.", undo: async () => { ran.push("second"); } });
  await undo.take();
  await undo.take();
  assert.deepEqual(ran, ["second"]);
  assert.deepEqual(undo.current(), { text: "Отменено.", state: "done" });
  time.pass(undoWindowMs);
  assert.equal(undo.current(), null);
});

test("a way back that fails says why and can be tried again", async () => {
  const time = clock();
  const undo = createUndo(time.timers);
  let tries = 0;
  undo.offer({ text: "Подписка скрыта.", undo: async () => { tries++; if (tries === 1) throw new Error("Связь с Ledger недоступна."); } });
  await undo.take();
  assert.deepEqual([undo.current()?.text, undo.current()?.state], ["Не отменено: Связь с Ledger недоступна.", "failed"]);
  await undo.take();
  assert.deepEqual([tries, undo.current()?.state], [2, "done"]);
});

test("listeners hear every change; an offer can be dropped (the screen it belongs to went)", () => {
  const time = clock();
  const undo = createUndo(time.timers);
  let heard = 0;
  const stop = undo.subscribe(() => { heard++; });
  undo.offer({ text: "А", undo: async () => undefined });
  undo.drop();
  stop();
  undo.offer({ text: "Б", undo: async () => undefined });
  assert.deepEqual([heard, undo.current()?.text], [2, "Б"]);
});

test("a new action while a way back runs keeps its own offer; a slow way back is not hidden by the ten seconds", async () => {
  const time = clock();
  const undo = createUndo(time.timers);
  let finish: () => void = () => undefined;
  undo.offer({ text: "Пара отклонена.", undo: () => new Promise<void>(resolve => { finish = resolve; }) });
  const taking = undo.take();
  time.pass(undoWindowMs + 1);
  assert.equal(undo.current()?.state, "running");
  undo.offer({ text: "Перевод подтверждён.", undo: async () => undefined });
  finish();
  await taking;
  assert.deepEqual(undo.current(), { text: "Перевод подтверждён.", state: "offered" });
});
