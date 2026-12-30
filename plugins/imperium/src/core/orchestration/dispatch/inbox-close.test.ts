// P3D-01e (D843, п. 6): строка входящих отмечается после обработчика, обработанных хранится не больше предела.
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { putInbox } from "../../storage/inbox.ts";
import { closeHostEvents, INBOX_KEPT } from "./inbox-close.ts";

let h: Harness;
afterEach(() => h.close());

const put = (count: number) => expect(h.uow.run((tx) => {
  for (let i = 0; i < count; i += 1) putInbox(tx, { id: `e${i}`, source: "bb", sourceKey: `bb:thread.idle:th:${i}`, payload: { kind: "thread.idle", threadId: "th" }, receivedTs: i + 1 });
}).ok).toBe(true);
const rows = () => h.sql<{ result: string | null; processed: number }>("SELECT result, processed_at IS NOT NULL AS processed FROM inbox ORDER BY received_ts");

describe("closeHostEvents", () => {
  it("пока обработчик идёт, строка не отмечена; после — handled; отказ обработчика — handler_failed", async () => {
    h = createHarness();
    put(2);
    const during: unknown[] = [];
    let calls = 0;
    await closeHostEvents({ uow: h.uow, now: () => 9, handle: async (event) => {
      during.push([event, rows()[calls]]);
      calls += 1;
      if (calls === 2) throw new Error("x");
    } });
    expect(during).toEqual([
      [{ name: "thread.idle", threadId: "th" }, { result: null, processed: 0 }],
      [{ name: "thread.idle", threadId: "th" }, { result: null, processed: 0 }],
    ]);
    expect(rows()).toEqual([{ result: "handled", processed: 1 }, { result: "handler_failed", processed: 1 }]);
  });

  it("обработанных остаётся 200, новейшие", async () => {
    h = createHarness();
    put(203);
    await closeHostEvents({ uow: h.uow, now: () => 9, handle: async () => undefined });
    expect(INBOX_KEPT).toBe(200);
    expect(h.sql("SELECT COUNT(*) AS n, MIN(received_ts) AS oldest FROM inbox")).toEqual([{ n: 200, oldest: 4 }]);
  });
});
