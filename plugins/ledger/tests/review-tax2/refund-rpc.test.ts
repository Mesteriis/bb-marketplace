// Review 2 of the second queue, finding 5: «возврат запрошен» is only for the year's last period (art. 115.Uno LIVA) — the
// RPC refuses it for the I–III quarters (and for a 130), not only the form.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("recordFiled: возврат за II кв. — отказ с объяснением, ничего не записано; за IV кв. — принят", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  for (const [code, id] of [["2T", "2"], ["4T", "4"]]) {
    await call("taxArchive.add", { kind: "period", id: `per-${id}`, taxpayerId: "tp", year: 2026, code });
    await call("taxArchive.add", { kind: "document", id: `doc-${id}`, periodId: `per-${id}`, name: "303.pdf", contentType: "application/pdf", issuedOn: "2027-01-20",
      contentBase64: Buffer.from("%PDF-303").toString("base64") });
    await call("taxArchive.add", { kind: "declaration", id: `dec-${id}`, periodId: `per-${id}`, documentId: `doc-${id}`, model: "303", formVersion: "2026",
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
  await assert.rejects(call("spainTax.recordFiled", { declarationId: "dec-2", resultMinor: "-21000", pendingMinor: "0", outcome: "refund" }),
    { code: "invalid", message: "Возврат по 303 запрашивается только за последний период года — IV квартал (ст. 115.Uno LIVA); за II квартал выберите «A compensar»." });
  assert.equal((await call("spainTax.reconcile", { year: 2026 })).rows.find((row: any) => row.quarter === 2 && row.model === "303").filedMinor, null);
  assert.deepEqual((await call("spainTax.recordFiled", { declarationId: "dec-4", resultMinor: "-21000", pendingMinor: "0", outcome: "refund" })).changed, true);
});
