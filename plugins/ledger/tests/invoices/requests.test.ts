// Commands of K1 with a request id and a preview token (tech audit 12): a token covers what the preview showed, the
// rectifications in force included; the same request id with another content is refused — it never returns success
// for a different command. Synthetic data, the plugin's own RPC.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";
import { closedMonth } from "./stand.ts";

test("аудит тех-12: предпросмотр аннулирования на 100 €, затем исправление −30 € — старый токен отклонён", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  const invoice = await stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }]);
  const id = invoice.id.slice("manual:".length);
  const voiding = { id, on: "2026-12-21", reason: "Ошибка" };
  const stale = (await call("invoices.previewVoid", voiding)).token;
  const rectify = { id, on: "2026-12-21", reason: "Скидка", lines: [{ index: 0, minor: "-3000" }] };
  await call("invoices.rectify", { requestId: randomUUID(), ...rectify, confirmation: (await call("invoices.previewRectify", rectify)).token });
  await assert.rejects(call("invoices.void", { requestId: randomUUID(), ...voiding, confirmation: stale }), { code: "conflict" });
});

test("аудит тех-12: тот же requestId с другим содержимым — отказ у каждой команды K1", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "150.00" }, { id: "r2", date: "2026-12-11", amount: "50.00" }],
    "2026-12-21T10:00:00Z");
  const { call, scope, account } = stand;
  await stand.startEmptyYear(2026);
  await closedMonth(stand);
  const a = await stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }]);
  const b = await stand.issue("2026-12-02", [{ description: "Работы", minor: "20000" }]);
  const aId = a.id.slice("manual:".length);
  const fields = (minor: string) => ({ ...scope, issuedOn: "2026-12-21", period: null, currency: "EUR", note: "", lines: [{ description: "Х", minor, vat: "client" }] });
  const checked: string[] = [];
  const twice = async (method: string, first: () => Promise<unknown>, second: () => Promise<unknown>) => {
    await first();
    await assert.rejects(second(), { code: "conflict" }, method);
    checked.push(method);
  };
  let request = randomUUID();
  await twice("invoices.createDraft", () => call("invoices.createDraft", { requestId: request, fields: fields("100") }),
    () => call("invoices.createDraft", { requestId: request, fields: fields("200") }));
  request = randomUUID();
  await twice("invoices.draftFromMonth", () => call("invoices.draftFromMonth", { requestId: request, contractId: "deal", month: "2026-11" }),
    () => call("invoices.draftFromMonth", { requestId: request, contractId: "deal", month: "2026-10" }));
  request = randomUUID();
  const rect = (minor: string) => ({ id: aId, on: "2026-12-21", reason: "Скидка", lines: [{ index: 0, minor }] });
  await twice("invoices.rectify", async () => call("invoices.rectify", { requestId: request, ...rect("-100"), confirmation: (await call("invoices.previewRectify", rect("-100"))).token }),
    async () => call("invoices.rectify", { requestId: request, ...rect("-200"), confirmation: (await call("invoices.previewRectify", rect("-200"))).token }));
  request = randomUUID();
  const doc = (kind: string) => ({ invoiceId: a.id, kind, on: "2026-12-21" });
  await twice("invoices.createDocument", async () => call("invoices.createDocument", { requestId: request, ...doc("act"), confirmation: (await call("invoices.previewDocument", doc("act"))).token }),
    async () => call("invoices.createDocument", { requestId: request, ...doc("act"), on: "2026-12-20", confirmation: (await call("invoices.previewDocument", { ...doc("act"), on: "2026-12-20" })).token }));
  request = randomUUID();
  const link = (minor: string) => ({ operation: { account, id: "r1" }, ...scope, feeMinor: "0", allocations: [{ invoiceId: b.id, minor }] });
  await twice("settlements.applyPayment", async () => call("settlements.applyPayment", { requestId: request, ...link("10000"), confirmation: (await call("settlements.previewPayment", link("10000"))).token }),
    () => call("settlements.applyPayment", { requestId: request, ...link("5000"), confirmation: "0".repeat(64) }));
  const paymentId = request;
  request = randomUUID();
  const unlink = (reason: string) => ({ paymentId, on: "2026-12-21", reason });
  await twice("settlements.unlink", async () => call("settlements.unlink", { requestId: request, ...unlink("Не тот"), confirmation: (await call("settlements.previewUnlink", unlink("Не тот"))).token }),
    () => call("settlements.unlink", { requestId: request, ...unlink("Другая причина"), confirmation: "0".repeat(64) }));
  await stand.pay("r2", []);
  request = randomUUID();
  const offset = (minor: string) => ({ ...scope, invoiceId: b.id, minor, on: "2026-12-21" });
  await twice("settlements.offset", async () => call("settlements.offset", { requestId: request, ...offset("1000"), confirmation: (await call("settlements.previewOffset", offset("1000"))).token }),
    () => call("settlements.offset", { requestId: request, ...offset("2000"), confirmation: "0".repeat(64) }));
  request = randomUUID();
  const voiding = (reason: string) => ({ id: aId, on: "2026-12-21", reason });
  await twice("invoices.void", async () => call("invoices.void", { requestId: request, ...voiding("Ошибка"), confirmation: (await call("invoices.previewVoid", voiding("Ошибка"))).token }),
    () => call("invoices.void", { requestId: request, ...voiding("Другое"), confirmation: "0".repeat(64) }));
  assert.deepEqual(checked, ["invoices.createDraft", "invoices.draftFromMonth", "invoices.rectify", "invoices.createDocument", "settlements.applyPayment",
    "settlements.unlink", "settlements.offset", "invoices.void"]);
});
