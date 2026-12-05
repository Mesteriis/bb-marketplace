// The quarter's package for the gestoría from the same documents as 303/349 (K1 audit 4): Ledger invoices, their
// rectifying invoices and voids by the document's date, each with its kept PDF; checked against the IVA register
// before it is issued. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { issuedBilling } from "../../src/adapters/bb/composition/financials.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
function port(stand: Stand) {
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  const client = { kind: "client", id: "client", name: "Синтетический клиент" };
  const registry = { list: () => ({ items: [contract, client], next: null }) } as never;
  return issuedBilling(openBillingStore(db), registry, { id: "owner", role: "owner" } as never, { contractId: "deal", billingProjectId: "proj" } as never, db);
}
const rectify = async (stand: Stand, id: string, on: string, lines: { index: number; minor: string }[]) => {
  const input = { id: id.slice("manual:".length), on, reason: "Скидка", lines };
  return stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
};

test("аудит K1-4: 6 000 € и 400 €, исправительный −45,32 € — в пакете три документа с PDF, итог 6 354,68 €; сверка с 349 проходит", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const a = await stand.issue("2026-12-01", [{ description: "Работы", minor: "600000" }]);
  await stand.issue("2026-12-02", [{ description: "Работы", minor: "40000" }]);
  const card = await rectify(stand, a.id, "2026-12-21", [{ index: 0, minor: "-4532" }]);
  const billing = port(stand);
  const query = { projectId: "proj", from: "2026-10-01", until: "2027-01-01" };
  const rows = [...billing.readIssued(query)];
  assert.deepEqual(rows.map(row => [row.number, row.documentOn, row.minor, row.originals.length]), [
    ["DEAL/2026/1", "2026-12-01", "600000", 1], ["DEAL/2026/2", "2026-12-02", "40000", 1], ["DEAL/2026/R/1", "2026-12-21", "-4532", 1]]);
  assert.equal(rows.reduce((sum, row) => sum + BigInt(row.minor), 0n), 635468n);
  assert.equal(rows[2].id, card.rectifications[0].id);
  assert.equal((await stand.call("spainTax.quarter", { year: 2026, quarter: 4 })).form349.rows[0].baseMinor, "635468");
  assert.equal(billing.check!(query), null);
});

test("аудит K1-4: исправление в IV квартале счёта неподанного III — 303 относит его к III, пакет IV — к IV: расхождение, отказ с объяснением", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const a = await stand.issue("2026-09-10", [{ description: "Работы", minor: "10000" }]);
  await rectify(stand, a.id, "2026-12-21", [{ index: 0, minor: "-3000" }]);
  assert.equal(port(stand).check!({ projectId: "proj", from: "2026-10-01", until: "2027-01-01" }),
    "Пакет расходится с налоговым регистром: в пакете база -30,00 EUR, в 303/349 квартала 0,00 EUR. Подайте или пересчитайте квартал до выпуска пакета.");
});
