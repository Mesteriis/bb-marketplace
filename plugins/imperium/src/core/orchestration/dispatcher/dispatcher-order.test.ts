// QD-06: одновременно нарушены класс эффекта и схема. Отказ записывается до уведомления.
import { expect, it, vi } from "vitest";
import { createDispatcher, type DispatcherDeps } from "./dispatcher.ts";
import type { OutboxRow } from "../../storage/outbox.ts";

it("несовпадение класса важнее ошибки payload, обработчик видит уже записанный отказ", async () => {
  const events: unknown[] = [];
  const row: OutboxRow = {
    id: "bad", kind: "thread.send", effectClass: "read", payload: null, targetNodeId: null,
    attempts: 1, state: "inflight", nextAt: null, dedupeKey: "bad", correlationId: null, causationId: null,
  };
  const outbox = {
    claim: vi.fn(() => ({ ok: true, value: [row] })),
    markFailed(id: string, options: unknown) {
      events.push([id, options]);
      return { ok: true };
    },
  };
  const dispatcher = createDispatcher({
    batchLimit: 1, clock: { now: () => 10 }, outbox: outbox as unknown as DispatcherDeps["outbox"],
    threads: {} as DispatcherDeps["threads"], federation: {} as DispatcherDeps["federation"],
    // Разбор остановок (P3D-05b) идёт своей единицей: двойнику достаточно её принять.
    uow: { run: () => ({ ok: true }) } as unknown as DispatcherDeps["uow"], recoverStops: () => undefined, isReady: () => true, safeMode: () => null,
    onOutcome: (r, outcome) => { events.push([r.id, outcome]); },
  });
  dispatcher.start();
  try {
    expect(await dispatcher.tick()).toEqual({ claimed: 1, done: 0, failed: 1, unknown: 0, retried: 0, errors: [] });
    expect(outbox.claim.mock.calls).toEqual([[10, 1]]);
    expect(events).toEqual([
      ["bad", { now: 10, error: "effect_class_mismatch" }],
      ["bad", { status: "failed", reason: "effect_class_mismatch" }],
    ]);
  } finally {
    dispatcher.stop();
  }
});
