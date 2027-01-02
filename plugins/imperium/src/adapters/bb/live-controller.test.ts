import { expect, it, vi } from "vitest";
import { createLiveController, type LiveHostPort } from "./live-controller.ts";
import type { LiveBasis } from "../../core/ports/live.ts";
import type { LiveAnswer } from "./live-contract.ts";

const at: LiveBasis = { campaignId: "run-1", attemptId: "a1", head: "a".repeat(40), basis: "b1", round: 1 };
const actor = { threadId: "thr_live", projectId: "bb-1" };
const signal = new AbortController().signal;

function stand() {
  let allowed = true;
  let scope = at;
  let time = 0;
  const stop = vi.fn(async () => ({ ok: true as const }));
  const start = vi.fn<LiveHostPort["start"]>(async () => ({ ok: true, port: 49152, browser: false, text: "готово" }));
  const wait = vi.fn(async (): Promise<LiveAnswer> => ({ ok: true, state: "ready", port: 49152, browser: false, listensAll: true }));
  const act = vi.fn(async (): Promise<LiveAnswer> => ({ ok: true, status: 200, text: "x".repeat(3990) + "СЕКРЕТ-ГРАНИЦА" + "y".repeat(3994) }));
  const ready = vi.fn(() => true);
  const begin = vi.fn(() => true);
  const action = vi.fn(() => true);
  const shot = vi.fn(() => true);
  const controller = createLiveController({
    access: who => allowed && who.threadId === "thr_live" && who.projectId === "bb-1" ? { ...scope, project: "p1" } : undefined,
    locate: async () => ({ hostId: "machine", path: "/copy" }), now: () => time,
    host: { start, wait, act, stop, beat: vi.fn(async () => ({ ok: true as const })) }, evidence: { begin, ready, act: action, shot },
    clean: text => text.replaceAll("СЕКРЕТ-ГРАНИЦА", "[пометка]"),
  });
  return { controller, stop, start, wait, act, begin, ready, action, shot, deny: () => { allowed = false; }, head: (head: string) => { scope = { ...scope, head }; },
    attempt: (attemptId: string) => { scope = { ...scope, attemptId }; }, expire: () => { time = 1_800_000; } };
}

it("по текущей попытке и SHA связывает готовность и чистит вывод до обрезки", async () => {
  const w = stand();
  const launch = { action: "start", head: "a".repeat(40), command: "node server.cjs" } as const;
  expect(await w.controller.call({ ...actor, threadId: "thr_other" }, launch, signal)).toEqual({ ok: false, reason: "not_current_acceptor" });
  expect(await w.controller.call(actor, { ...launch, head: "f".repeat(40) }, signal)).toEqual({ ok: false, reason: "not_current_acceptor" });
  expect(w.start).not.toHaveBeenCalled();
  expect(await w.controller.call(actor, launch, signal)).toMatchObject({ ok: true, port: 49152, browser: false });
  expect(w.ready).toHaveBeenCalledExactlyOnceWith({ campaignId: "run-1", attemptId: "a1", head: "a".repeat(40), basis: "b1", round: 1 }, expect.any(String));
  const read = { action: "act", head: "a".repeat(40), act: { kind: "http", path: "/" } } as const;
  const result = await w.controller.call(actor, read, signal);
  expect(result).toEqual({ ok: true, status: 200, text: "метка]" + "y".repeat(3994) });
  expect(w.action).toHaveBeenCalledExactlyOnceWith(at, expect.any(String), "http");
  w.attempt("a2");
  expect(await w.controller.call(actor, read, signal)).toEqual({ ok: false, reason: "not_started" });
  w.head("f".repeat(40));
  expect(await w.controller.call(actor, read, signal)).toEqual({ ok: false, reason: "not_current_acceptor" });
  expect(w.act).toHaveBeenCalledTimes(1);
  await w.controller.close();
  expect(w.stop).toHaveBeenCalledTimes(1);
});

it("снимок и неудачное действие не заменяют браузерное действие, а новый пуск получает новый ключ", async () => {
  const w = stand();
  const launch = { action: "start", head: at.head, command: "node server.cjs" } as const;
  expect(await w.controller.call(actor, launch, signal)).toMatchObject({ ok: true });
  w.act.mockResolvedValueOnce({ ok: false, reason: "browser_unavailable" });
  const action = { action: "act", head: at.head, act: { kind: "open", path: "/" } } as const;
  expect(await w.controller.call(actor, action, signal)).toEqual({ ok: false, reason: "browser_unavailable" });
  w.act.mockResolvedValueOnce({ ok: true, png: "iVBORw0KGgo=" });
  expect(await w.controller.call(actor, { ...action, act: { kind: "shot" } }, signal)).toMatchObject({ ok: true, shot: expect.any(String) });
  expect(w.action).not.toHaveBeenCalled();
  expect(await w.controller.call(actor, action, signal)).toMatchObject({ ok: true });
  const first = w.start.mock.calls[0];
  const firstSession = first?.[1].id;
  expect(w.action).toHaveBeenCalledExactlyOnceWith(at, firstSession, "browser");
  expect(w.shot).toHaveBeenCalledExactlyOnceWith(at, firstSession, expect.objectContaining({ attemptId: "a1" }));
  expect(await w.controller.call(actor, { action: "stop", head: at.head }, signal)).toEqual({ ok: true });
  expect(await w.controller.call(actor, launch, signal)).toMatchObject({ ok: true });
  const secondSession = w.start.mock.calls[1]?.[1].id;
  expect(secondSession).toEqual(expect.any(String));
  expect(secondSession).not.toBe(firstSession);
  expect(w.begin.mock.calls).toEqual([[at, firstSession], [at, secondSession]]);
  await w.controller.close();
});

it("очищает текст диалога до ограничения в 300 знаков и возвращает его вместе со снимком", async () => {
  const w = stand();
  await w.controller.call(actor, { action: "start", head: at.head, command: "node server.cjs" }, signal);
  w.act.mockResolvedValueOnce({ ok: true, png: "iVBORw0KGgo=", dialog: "я".repeat(290) + "СЕКРЕТ-ГРАНИЦА" + "zzz" });
  try {
    expect(await w.controller.call(actor, { action: "act", head: at.head, act: { kind: "shot" } }, signal))
      .toEqual({ ok: true, shot: expect.any(String), dialog: "я".repeat(290) + "[пометка]z" });
  } finally { await w.controller.close(); }
});

it("starting сохраняет аренду, wait сообщает готовность и записывает основание один раз", async () => {
  const w = stand();
  w.start.mockResolvedValueOnce({ ok: true, state: "starting", text: "ставятся зависимости" });
  const pending = { action: "wait", head: "a".repeat(40) } as const;
  expect(await w.controller.call(actor, { action: "start", head: "a".repeat(40), command: "npm ci && npm run dev" }, signal))
    .toEqual({ ok: true, state: "starting", text: "ставятся зависимости" });
  expect(w.stop).not.toHaveBeenCalled();
  expect(w.ready).not.toHaveBeenCalled();
  expect(await w.controller.call(actor, { action: "act", head: "a".repeat(40), act: { kind: "http", path: "/" } }, signal))
    .toEqual({ ok: false, reason: "not_ready" });
  expect(await w.controller.call(actor, pending, signal))
    .toEqual({ ok: true, state: "ready", port: 49152, browser: false, listensAll: true, recorded: true });
  expect(await w.controller.call(actor, pending, signal)).toMatchObject({ ok: true, state: "ready" });
  expect(w.wait).toHaveBeenCalledTimes(1);
  expect(w.ready).toHaveBeenCalledTimes(1);
  await w.controller.close();
});

it.each(["выход", "пауза или отмена", "срок"])("сторож отзывает аренду при событии «%s»", async reason => {
  const w = stand();
  expect(await w.controller.call(actor, { action: "start", head: "a".repeat(40), command: "make run" }, signal)).toMatchObject({ ok: true });
  if (reason === "выход") await w.controller.threadEnded("thr_live");
  else {
    if (reason === "срок") w.expire();
    else w.deny();
    await w.controller.sweep();
  }
  expect(w.stop).toHaveBeenCalledTimes(1);
  await w.controller.close();
  expect(w.stop).toHaveBeenCalledTimes(1);
});
