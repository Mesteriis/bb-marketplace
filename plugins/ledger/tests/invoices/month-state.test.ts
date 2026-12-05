// One state of a contract's month for every consumer (K1c): a month a Ledger invoice holds by its calculation line is
// invoiced; a draft with that line is «черновик счёта есть». Synthetic data, the plugin's own RPC.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { monthStates } from "../../src/adapters/bb/billing/month-state.ts";
import { issuedBilling } from "../../src/adapters/bb/composition/financials.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { closedMonth, draftOfMonth } from "./stand.ts";

test("месяц закрыт → черновик счёта Ledger со строкой расчёта → выпущен: «Обзор», ожидаемые счета, пакет квартала, состояние месяца", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  const { call, bb } = stand;
  const db = bb.storage.database() as unknown as ImportDatabase;
  await closedMonth(stand);
  const store = openBillingStore(db);
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  const client = { kind: "client", id: "client", name: "Синтетический клиент" };
  const registry = { list: () => ({ items: [contract, client], next: null }) } as never;
  const config = { contractId: "deal", billingProjectId: "proj" } as never;
  const port = issuedBilling(store, registry, { id: "owner", role: "owner" } as never, config, db);
  const seen = async () => ({
    overview: (await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" })).invoicesToIssue,
    expected: [...store.readExpected("deal", "2026-10-01", "2027-01-01")].map(row => row.month),
    issued: [...port.readIssued({ projectId: "proj", from: "2026-10-01", until: "2027-01-01" })].map(row => [row.number, row.minor]),
    states: monthStates(db, "deal").map(row => [row.month, row.state]),
  });
  assert.deepEqual(await seen(), { overview: [{ month: "2026-11", version: 1 }], expected: ["2026-11"], issued: [], states: [["2026-11", "closed"]] });
  const id = await draftOfMonth(stand);
  assert.deepEqual(await seen(), { overview: [{ month: "2026-11", version: 1, draft: true }], expected: ["2026-11"], issued: [],
    states: [["2026-11", "draft"]] });
  const { token } = await call("invoices.previewIssue", { id });
  await call("invoices.issue", { id, confirmation: token });
  assert.deepEqual(await seen(), { overview: [], expected: [], issued: [["DEAL/2026/1", "785600"]], states: [["2026-11", "issued"]] });
});
