// Review 3 of the K1 audit, 7: a client's debt in roubles is seen in «Кешфлоу» — its own line in its own currency, never
// added to the euros.
import assert from "node:assert/strict";
import { test } from "node:test";
import { receivableEnvelope } from "../../src/core/cashflow/receivable.ts";

test("проверка 3, 7: долг 1 000,00 € и 5 000,00 ₽ — конверт в евро 1 000,00, рубли отдельной строкой в своей валюте", () => {
  const envelope = receivableEnvelope([
    { clientId: "client", client: "Синтетический клиент", currency: "EUR", minor: "100000" },
    { clientId: "client", client: "Синтетический клиент", currency: "RUB", minor: "500000" },
  ]);
  assert.deepEqual([envelope?.minor, envelope?.lines], ["100000", [
    { label: "Синтетический клиент", minor: "100000" },
    { label: "Синтетический клиент · 5 000,00 RUB (в своей валюте, к евро не прибавляется)", minor: null },
  ]]);
  // Roubles alone: the envelope is there, its euro total zero.
  const only = receivableEnvelope([{ clientId: "client", client: "Синтетический клиент", currency: "RUB", minor: "500000" }]);
  assert.deepEqual([only?.minor, only?.lines.map(row => row.minor)], ["0", [null]]);
});
