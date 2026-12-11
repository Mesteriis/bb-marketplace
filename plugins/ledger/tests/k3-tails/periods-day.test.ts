// Review of move 2 of the K3 tails, Important 1: every day of «Периоды» is Ledger's day — the filing's line, the composition's
// line, the journal and the finding «месяц закрыт после подачи» alike (they were UTC's for the filings and the months).
// A 130 of IV loaded on 10.01.2027 at 23:30 UTC (11.01, 00:30 in Madrid), the November calculation closed at 00:30 UTC
// of 11.01 — the same day in Madrid: no «после подачи». The moments written are not rewritten. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closedMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("130 IV загружена 10.01.2027 23:30 UTC: все строки квартала — 11.01.2027; месяц, закрытый в 00:30 UTC 11.01, не «после подачи»", async t => {
  const s = await settlementStand(t, [], "2027-01-10T23:30:00Z");
  await s.call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L",
    address: "Calle Sintética 1, 46001 València", timeZone: "Europe/Madrid" });
  await closedMonth(s);
  await s.call("taxArchive.add", { kind: "period", id: "p4T", taxpayerId: "biz", year: 2026, code: "4T" });
  await s.call("taxArchive.add", { kind: "document", id: "f4T", periodId: "p4T", name: "130.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d4T", periodId: "p4T", model: "130", formVersion: "2026", documentId: "f4T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const db = s.bb.storage.database() as any;
  db.exec("UPDATE ledger_billing_versions SET body = json_set(body, '$.closedAt', '2027-01-11T00:30:00.000Z')");
  const fourth = (await s.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 4);
  assert.deepEqual(fourth.frozen.filter((row: any) => row.on !== null && ["filing", "composition"].includes(row.kind)).map((row: any) => [row.kind, row.on]),
    [["filing", "2027-01-11"], ["composition", "2027-01-11"]]);
  assert.deepEqual((await s.call("periods.check")).findings.filter((row: any) => row.text.includes("после подачи")), []);
});
