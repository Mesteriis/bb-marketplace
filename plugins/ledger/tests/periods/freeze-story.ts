// K3b: a synthetic autónomo with every kind of freeze Ledger keeps (spec §1): November's calculation closed by contract (F1),
// a monitor put to use in October (its write-off frozen when the 130 of IV enters the archive, F11), the 130 and 303 of
// IV 2026 in the AEAT archive (F10; the 130's rows fixed, F6; the 303's provisional list, then the owner's filing, F7) and
// the model 100 of 2025 in the archive (the year closed, F5). The same story is captured by main 5d1ee926 (the copy before
// the period journal) and played by the tests of this version. Synthetic data only.
import type { TestContext } from "node:test";
import { closedMonth } from "../invoices/stand.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

export async function freezeStory(t: TestContext) {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  await stand.issue("2026-12-05", [{ description: "Работы (синтетика)", minor: "100000", vat: "domestic" }]);
  await stand.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-10-05", isNew: true,
    source: null, costMinor: "45000" });
  await stand.travel("2027-01-20");
  const declaration = (id: string, periodId: string, model: string, documentId: string) => stand.call("taxArchive.add", { kind: "declaration", id, periodId,
    model, formVersion: "2026", documentId, filingYear: model === "100" ? 2025 : 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const document = (id: string, periodId: string, name: string) => stand.call("taxArchive.add", { kind: "document", id, periodId, name,
    contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await document("d130", "p4", "130-4T.pdf");
  await declaration("decl130", "p4", "130", "d130");
  await document("d303", "p4", "303-4T.pdf");
  await declaration("decl303", "p4", "303", "d303");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p25", taxpayerId: "biz", year: 2025, code: "0A" });
  await document("d100", "p25", "100-2025.pdf");
  await declaration("decl100", "p25", "100", "d100");
  return stand;
}
