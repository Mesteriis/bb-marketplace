// Tails of K3, move 2 (K3c-3 review, gate.ts:100): F3 named the day after the issue's own quarter even when the next one is
// filed too — 303 of I and II filed, an invoice dated in March: «не раньше 01.04», a day of the filed II. The period rule
// names the first open day (01.07); F3 now names the same. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

test("303 поданы за I и II кварталы 2026: счёт датой 10.03.2026 — отказ «не раньше 01.07.2026», первый открытый день", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  for (const quarter of [1, 2]) {
    await s.call("taxArchive.add", { kind: "period", id: `p${quarter}`, taxpayerId: "biz", year: 2026, code: `${quarter}T` });
    await s.call("taxArchive.add", { kind: "document", id: `f${quarter}`, periodId: `p${quarter}`, name: "303.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
    await s.call("taxArchive.add", { kind: "declaration", id: `d${quarter}`, periodId: `p${quarter}`, model: "303", formVersion: "2026", documentId: `f${quarter}`,
      filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
  await assert.rejects(s.issue("2026-03-10", [{ description: "Работы", minor: "10000", vat: "domestic" }]), { code: "invalid",
    message: "I квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.07.2026." });
});
