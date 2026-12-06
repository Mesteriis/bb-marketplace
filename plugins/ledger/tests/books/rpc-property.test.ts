// K2a, property through the RPC: 200 random K1 histories — invoices of IV (Spanish and EU), payments, purchases,
// corrections and voids, posting at random moments, the filing of 303/349 recorded (or only a declaration in the archive:
// a provisional list), late documents (a MacTower sale imported after the filing — a rectificativa, recorded or not),
// documents of I. After each posting: posting again adds nothing, the guard is green, every difference of
// books.reconcile is explained by the calculation itself; posting twice from the same state writes the same entries.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { generator } from "../spain-tax/archive-profile.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { recordFiling, rectify } from "../settlements/filing.ts";

const day = (from: string, plus: number) => new Date(Date.parse(`${from}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10);

test("K2a, свойство: 200 историй K1 через RPC — повтор «Провести» пуст, страж зелёный, расхождений сверки без объяснения нет", { timeout: 3_600_000 }, async t => {
  const reasons: Record<string, number> = {};
  const seen = { posts: 0, explained: 0, filed: 0, provisional: 0, late: 0, amended: 0, corrections: 0 };
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const next = generator(20261206 + round);
    const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "100000.00" }], "2026-11-02T10:00:00Z");
    const db = stand.bb.storage.database() as unknown as ImportDatabase;
    await stand.call("registry.add", { kind: "contract", id: "arc", clientId: "client", reference: "C-arch", importedArchive: "arch" });
    let archived = 0;
    const imported = (month: string) => db.prepare("INSERT INTO imported_invoices VALUES ('arch', ?, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')")
      .run(Number(month.slice(0, 4)), ++archived, month, String(1_000 + next(400_000)));
    const invoices: { id: string }[] = [];
    async function post() {
      const result = await stand.call("books.post");
      seen.posts++;
      assert.deepEqual(await stand.call("books.post"), { added: 0 }, `история ${round}: повтор добавил записи`);
      const rows = db.prepare("SELECT body FROM ledger_books_entries ORDER BY seq").all().map(row => JSON.parse(String(row.body)));
      const reconcile = await stand.call("books.reconcile");
      assert.deepEqual(reconcile.check, { ok: true, problems: [] }, `история ${round}: страж`);
      const open = reconcile.differences.filter((row: any) => row.explained === null);
      assert.deepEqual(open, [], `история ${round}: расхождения без объяснения`);
      seen.explained += reconcile.differences.length;
      for (const row of reconcile.differences) reasons[`${row.area}: ${row.explained}`] = (reasons[`${row.area}: ${row.explained}`] ?? 0) + 1;
      return { result, rows };
    }
    // IV: invoices, a payment, purchases; posting at random moments.
    const days = Array.from({ length: 1 + next(4) }, () => day("2026-11-02", next(40))).sort();
    for (const on of days) {
      await stand.travel(on);
      invoices.push(await stand.issue(on, [{ description: "Работы", minor: String(1_000 + next(500_000)), vat: next(3) === 0 ? "eu_b2b" : "domestic" }]));
      if (next(3) === 0) await post();
    }
    if (next(2)) imported("2026-11");
    await stand.travel("2026-12-12");
    if (next(2)) await stand.pay("r1", [{ invoiceId: invoices[0].id, minor: "1000" }]).catch(() => undefined);
    if (next(2)) {
      await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: `p${round}`, supplier: "SYNTHTOOLS SL", category: "other",
        date: "2026-12-11", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
      await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: `p${round}`, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
        vatNumber: null, reference: "ST-1" });
    }
    if (next(2)) {
      seen.corrections++;
      await rectify(stand, invoices[next(invoices.length)].id, "2026-12-12", "-" + String(1 + next(900))).catch(() => undefined);
    }
    if (next(2)) await post();
    // The filing of IV: recorded with its day, or only the declaration in the archive (the provisional list).
    await stand.travel("2027-01-20");
    const provisional = next(4) === 0;
    if (provisional) {
      seen.provisional++;
      await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
      await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "303-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
      await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "303", formVersion: "2026", documentId: "d4", filingYear: 2026,
        filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
    } else {
      seen.filed++;
      await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
      if (next(2)) await recordFiling(stand.call, "349", 2026, 4, "2027-01-20");
    }
    if (next(2)) await post();
    // After the filing: corrections and voids (they go to I), a MacTower sale of IV imported late, documents of I.
    await stand.travel("2027-01-28");
    for (let n = 0; n < next(3); n++) {
      const target = invoices[next(invoices.length)];
      if (next(2)) {
        const input = { id: target.id.slice("manual:".length), on: "2027-01-28", reason: "Ошибка" };
        // A paid invoice or one with a correction is refused: a lawful refusal, the history goes on.
        await stand.call("invoices.previewVoid", input).then(({ token }) => stand.call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token }))
          .catch(() => undefined);
      } else await rectify(stand, target.id, "2027-01-28", "-" + String(1 + next(900))).catch(() => undefined);
    }
    if (next(2)) await stand.issue("2027-01-28", [{ description: "Работы", minor: String(1_000 + next(300_000)), vat: "domestic" }]);
    if (!provisional && next(2)) {
      seen.late++;
      imported("2026-12");
      if (next(2)) await post();
      if (next(2)) {
        const preview = await stand.call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 }).catch(() => null);
        if (preview?.documents.length) {
          await stand.call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-28", resultMinor: preview.quotaMinor, confirmation: preview.token });
          seen.amended++;
        }
      }
    }
    if (provisional && next(2)) await recordFiling(stand.call, "303", 2026, 4, null, next(2) ? "in" : "out");
    const { rows } = await post();
    // Deterministic: a fresh book posted from the same state holds the same standing entries.
    db.exec("DELETE FROM ledger_books_entries");
    await stand.call("books.post");
    const again = db.prepare("SELECT body FROM ledger_books_entries ORDER BY seq").all().map(row => JSON.parse(String(row.body)));
    const standing = (list: any[]) => {
      const reversed = new Set(list.map(row => row.reverses).filter(Boolean));
      return list.filter(row => row.reverses === null && !reversed.has(row.seq)).map(({ seq: _seq, recordedOn: _on, reverses: _r, ...row }) => row)
        .sort((a, b) => `${a.book}${a.document}`.localeCompare(`${b.book}${b.document}`));
    };
    assert.deepEqual(standing(again), standing(rows), `история ${round}: проведение не детерминировано`);
  });
  assert.ok(seen.filed >= 100 && seen.provisional >= 25 && seen.late >= 40 && seen.amended >= 10, JSON.stringify(seen));
  t.diagnostic(JSON.stringify({ ...seen, reasons }));
});
