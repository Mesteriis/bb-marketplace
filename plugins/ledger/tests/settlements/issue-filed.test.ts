// Review 6 of the K1 audit, 2: a manual invoice with an operation date in a quarter whose 303 is filed is refused the same
// way whether the filing is recorded (a confirmed or a provisional list) or only its PDF is in the archive — Ledger does not
// issue into a filed period; such an invoice is the period's rectificativa. Synthetic data; the reviewer's N3.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";
import { recordFiling } from "./filing.ts";

const refusal = "IV квартал 2026 подан (303): дата операции 30.11.2026 в поданном периоде. Счёт за неё выставить нужно (RD 1619/2012), но Ledger не выпускает его в поданный период: выставьте его в MacTower и внесите через «Перенос MacTower» — он пойдёт в autoliquidación rectificativa за IV квартал 2026 (обязательство в бюджете; «Налоги Испании» → «Исправление поданных деклараций», запись «подана»).";

test("проверка 6, 2 (N3): 303 IV записана 20.01 без PDF в архиве — счёт 25.01 с датой операции 30.11.2026 отклоняется, как при декларации в архиве", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-25");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await assert.rejects(stand.issue("2027-01-25", [{ description: "Консультации", minor: "25000", vat: "domestic" }], { operationOn: "2026-11-30" }),
    { message: refusal });
});

test("проверка 6, 2: предварительный список (PDF в архиве, подача не записана) — тот же отказ", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-25");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "p4-doc", periodId: "p4", name: "303.pdf", contentType: "application/pdf", contentBase64: "YWJj",
    issuedOn: "2027-01-20" });
  await stand.call("taxArchive.add", { kind: "declaration", id: "p4-d", periodId: "p4", model: "303", formVersion: "2026", documentId: "p4-doc",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await assert.rejects(stand.issue("2027-01-25", [{ description: "Консультации", minor: "25000", vat: "domestic" }], { operationOn: "2026-11-30" }),
    { message: refusal });
});
