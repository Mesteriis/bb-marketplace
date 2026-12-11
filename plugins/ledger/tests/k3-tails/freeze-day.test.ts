// Tails of K3 (slice of K3 tails, ba110b43): the days of the earlier freezes (filings, the archive, a closed year or month)
// were taken from UTC — near midnight in Madrid a day early. They are Ledger's day now, as every day of Ledger. The journal
// compares freezes by their key, so a journal already moved keeps its entries (nothing is recounted at an update).
// Synthetic data: a 130 of II loaded on 30.09.2026 at 22:30 UTC — 01.10.2026, 00:30 in Madrid.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { currentFreezes } from "../../src/adapters/bb/periods/journal.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("заморозка «Модель 130 в архиве AEAT» от 30.09.2026 22:30 UTC — день 01.10.2026 по Мадриду", async t => {
  const s = await settlementStand(t, [], "2026-09-30T22:30:00Z");
  await s.call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L",
    address: "Calle Sintética 1, 46001 València", timeZone: "Europe/Madrid" });
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await s.call("taxArchive.add", { kind: "document", id: "f2T", periodId: "p2T", name: "130.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d2T", periodId: "p2T", model: "130", formVersion: "2026", documentId: "f2T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const freezes = currentFreezes(s.bb.storage.database() as unknown as ImportDatabase);
  assert.deepEqual(freezes.filter(row => row.key === "archive:d2T" || row.key === "filed:130:2026:2").map(row => [row.key, row.on]),
    [["filed:130:2026:2", "2026-10-01"], ["archive:d2T", "2026-10-01"]]);
});
