// K3d-4 (spec of K3d, slices): the parts of a closing replaced by a filing (`filedParts` → `closesToSupersede`, the «после
// закрытия» lines) follow the one «подано» of «Периоды» (`stateSources().filings`, as `levelStates` reads it), not the filed
// periods' table apart. They differ in one case: a 349 in the AEAT archive with a recorded 303 and no 349 record of its own
// (a profile of an earlier layout) — «Периоды» count the 349 filed (from the 303's view), the table alone did not, so the
// close's 349 part stayed compared. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { followJournal } from "../../src/adapters/bb/periods/journal.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("349 в архиве без своей записи при записанной 303: часть 349 закрытия заменена, как «Периоды» считают квартал", async t => {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  const db = s.bb.storage.database() as any;
  await s.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente UE", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business", address: "Straße 1, Berlin" });
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "eu_b2b" }]);
  await s.travel("2026-10-05");
  const close = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: close.token });
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f349", periodId: "p3T", name: "349.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d349", periodId: "p3T", model: "349", formVersion: "2026", documentId: "f349", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  // As a profile of an earlier layout has it: the 349 in the archive, no 349 record; its part not yet replaced.
  db.exec("DELETE FROM ledger_filed_periods WHERE id = '349:2026:3'");
  db.exec("UPDATE ledger_filed_periods SET body = json_remove(body, '$.documents', '$.filedOn') WHERE id = '303:2026:3'");
  db.exec("DELETE FROM ledger_period_journal WHERE key = 'close:2026:3:349'");
  const third = async () => (await s.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 3);
  assert.ok((await third()).frozen.some((row: any) => row.kind === "filing" && row.label.startsWith("Модель 349")), "«Периоды» считают 349 поданной");
  // The journal follows the freezes (as at any write of a filing): the parts are compared again.
  followJournal(db, { actor: "ledger", at: "2026-10-05T10:00:00.000Z", reason: null });
  const parts = db.prepare("SELECT key FROM ledger_period_journal WHERE key LIKE 'close:2026:3:%' ORDER BY sequence").all().map((row: any) => row.key);
  assert.deepEqual(parts, ["close:2026:3:303", "close:2026:3:349"]);
});
