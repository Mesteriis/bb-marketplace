// D1113: учёт чтений панели — «Обновить» показывает, идут ли они и удались ли.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_TIMEOUT_MS } from "./panel-rpc.ts";
import { watchReads } from "./read-watch.ts";

afterEach(() => vi.useRealTimers());

/** Клиент, чьи ответы отпускает тест. */
function held() {
  const waiting: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
  const rpc = { call: () => new Promise<unknown>((resolve, reject) => void waiting.push({ resolve, reject })) };
  return { rpc, waiting };
}
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("watchReads", () => {
  it("считает идущие чтения, сообщает о каждой перемене и отдаёт ответ как есть", async () => {
    const h = held();
    const reads = watchReads(h.rpc);
    const seen: number[] = [];
    reads.subscribe(() => seen.push(reads.state().pending));
    const answers = ["view.board", "projects.list", "projects.candidates"].map((method) => reads.rpc.call(method));
    expect(reads.state()).toEqual({ pending: 3, failed: 0 });
    for (const [i, one] of h.waiting.entries()) one.resolve({ ok: true, value: i });
    expect(await Promise.all(answers)).toEqual([{ ok: true, value: 0 }, { ok: true, value: 1 }, { ok: true, value: 2 }]);
    await flush();
    expect(reads.state()).toEqual({ pending: 0, failed: 0 });
    expect(seen).toEqual([1, 2, 3, 2, 1, 0]);
  });

  it("сбой чтения — бросок или ответ без ok: true; вызывающий получает то же самое", async () => {
    const h = held();
    const reads = watchReads(h.rpc);
    const thrown = reads.rpc.call("view.board");
    const refused = reads.rpc.call("view.task");
    h.waiting[0]!.reject(new Error("offline"));
    h.waiting[1]!.resolve({ ok: false, code: "not_found" });
    await expect(thrown).rejects.toThrow("offline");
    expect(await refused).toEqual({ ok: false, code: "not_found" });
    await flush();
    expect(reads.state()).toEqual({ pending: 0, failed: 2 });
  });

  it("исчезнувший проект не считается сбоем обновления", async () => {
    const h = held();
    const reads = watchReads(h.rpc);
    const reply = reads.rpc.call("view.attention", { projectId: "p1" });
    h.waiting[0]!.resolve({ ok: false, code: "not_found" });
    expect(await reply).toEqual({ ok: false, code: "not_found" });
    expect(reads.state()).toEqual({ pending: 0, failed: 0 });
  });

  it("команды и вход владельца не считаются", () => {
    const h = held();
    const reads = watchReads(h.rpc);
    for (const method of ["task.create", "owner.session.open", "view_filter"]) void reads.rpc.call(method);
    expect(reads.state()).toEqual({ pending: 0, failed: 0 });
    expect(h.waiting).toHaveLength(3);
  });

  it("чтение без ответа дольше таймаута RPC — сбой, а не вечное ожидание; поздний ответ счёт не меняет", async () => {
    vi.useFakeTimers();
    const h = held();
    const reads = watchReads(h.rpc);
    void reads.rpc.call("view.board");
    await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS - 1);
    expect(reads.state()).toEqual({ pending: 1, failed: 0 });
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.state()).toEqual({ pending: 0, failed: 1 });
    h.waiting[0]!.resolve({ ok: true, value: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.state()).toEqual({ pending: 0, failed: 1 });
  });
});
