// K2a, review 1, property through the RPC: 200 random autónomo histories (the reviewer's generator) — invoices of IV,
// Spanish and EU, a contract with a 15 % retention, payments (partial or exact), a Spanish purchase (some with 50 % of
// business use), an EU purchase by reverse charge, an expense in RUB without a rate, a fixed asset, corrections and voids
// before and after the filing, the filing of 303/349 recorded or only a declaration in the archive (a provisional list),
// a MacTower sale of IV imported after the filing (its rectificativa recorded or not), invoices of I. The books count
// their own sums. The reconciliation is green in every history but those with a client's advance (a correction after the
// payment leaves one): there the IRPF income differs by exactly the advance — the calculation's known defect, its own
// literal test. Posting is idempotent; the guard is green; posting the same state anew gives the same standing entries.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { generator } from "../spain-tax/archive-profile.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { recordFiling, rectify } from "../settlements/filing.ts";

const day = (from: string, plus: number) => new Date(Date.parse(`${from}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10);

test("K2a, проверка 1, свойство: 200 историй через RPC — сверка двух независимых счётов зелёная в каждой, повтор «Провести» пуст, страж без ошибок", { timeout: 3_600_000 }, async t => {
  const seen = { green: 0, advance: 0, explained: 0, retention: 0, rub: 0, asset: 0, eu: 0, filed: 0, provisional: 0, late: 0, amended: 0, voids: 0, share: 0 };
  const reasons: Record<string, number> = {};
  for (let round = 0; round < 200; round++) await t.test(`история ${round}`, async t => {
    const next = generator(9100 + round);
    const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "10.00" }], "2026-10-02T10:00:00Z");
    const { call } = stand;
    const db = stand.bb.storage.database() as unknown as ImportDatabase;
    await call("registry.add", { kind: "contract", id: "arc", clientId: "client", reference: "C-arch", importedArchive: "arch" });
    let archived = 0;
    const imported = (month: string) => db.prepare("INSERT INTO imported_invoices VALUES ('arch', ?, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')")
      .run(Number(month.slice(0, 4)), ++archived, month, String(1_000 + next(400_000)));
    // A retention with no IVA on the invoice is the calculation's second known defect (its own literal test): with a
    // retention, the lines here carry IVA.
    const retention = next(3) === 0;
    if (retention) {
      seen.retention++;
      await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" });
    }
    const invoices: { id: string; totalMinor: string }[] = [];
    const days = Array.from({ length: 1 + next(4) }, () => day("2026-10-02", next(70))).sort();
    for (const on of days) {
      await stand.travel(on);
      invoices.push(await stand.issue(on, [{ description: "Работы", minor: String(1_000 + next(500_000)), vat: next(3) === 0 && !retention ? "eu_b2b" : "domestic" }]));
    }
    if (next(2)) imported("2026-11");
    await stand.travel("2026-12-14");
    // Payments: a part of the first invoice, or the whole of the last one — never above what it asks.
    if (next(2)) await stand.pay("r1", [{ invoiceId: invoices[0].id, minor: "1000" }]).catch(() => undefined);
    if (next(2) && invoices.length > 1) {
      // A receipt of exactly what the last invoice asks, imported as the bank statement says it.
      const minor = invoices.at(-1)!.totalMinor;
      const content = `id,date,amount,currency,description\nr2,2026-12-12,${BigInt(minor) / 100n}.${String(BigInt(minor) % 100n).padStart(2, "0")},EUR,Synthetic client payment\n`;
      const preview = await call("accounts.previewImport", { id: stand.account, format: "csv", content });
      await call("accounts.applyImport", { id: stand.account, format: "csv", content, confirmation: preview.token });
      await stand.pay("r2", [{ invoiceId: invoices.at(-1)!.id, minor }]);
    }
    if (next(2)) {
      const share = next(2) === 0;
      if (share) seen.share++;
      await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "p1", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-12-11", minor: "24200",
        currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200", ...share ? { businessPercent: 50 } : {} } } });
      await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "p1", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
    }
    if (next(2)) {
      seen.eu++;
      await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "eu1", supplier: "SYNTHCLOUD LTD", category: "other", date: "2026-11-20", minor: "5000",
        currency: "EUR", basis: "Cloud (sintética)" } });
      await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "eu1", regime: "eu_reverse", supplierName: "Synthcloud Ltd", country: "IE", vatNumber: "IE9999999W", reference: "SC-1" });
    }
    if (next(3) === 0) {
      seen.rub++;
      await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "rub1", supplier: "СИНТЕТИКА ООО", category: "other", date: "2026-11-21", minor: "500000",
        currency: "RUB", basis: "Сервис (синтетика)" } });
    }
    if (next(2)) {
      seen.asset++;
      await call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-10-06", isNew: true, source: null, costMinor: String(30_000 + next(200_000)) });
    }
    if (next(2)) await rectify(stand, invoices[next(invoices.length)].id, "2026-12-14", "-" + String(1 + next(900))).catch(() => undefined);
    if (next(2)) await call("books.post");
    await stand.travel("2027-01-20");
    const provisional = next(4) === 0;
    if (provisional) {
      seen.provisional++;
      await call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
      await call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "303-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
      await call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "303", formVersion: "2026", documentId: "d4", filingYear: 2026, filingDueOn: null,
        directDebitDueOn: null, deadlineSource: null });
    } else {
      seen.filed++;
      await recordFiling(call, "303", 2026, 4, "2027-01-20");
      if (next(2)) await recordFiling(call, "349", 2026, 4, "2027-01-20");
    }
    if (next(2)) await call("books.post");
    await stand.travel("2027-01-28");
    for (let n = 0; n < next(3); n++) {
      const target = invoices[next(invoices.length)];
      if (next(2)) {
        const input = { id: target.id.slice("manual:".length), on: "2027-01-28", reason: "Ошибка" };
        const done = await call("invoices.previewVoid", input).then(({ token }: { token: string }) => call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token }))
          .catch(() => null);
        if (done) seen.voids++;
      } else await rectify(stand, target.id, "2027-01-28", "-" + String(1 + next(900))).catch(() => undefined);
    }
    if (next(2)) await stand.issue("2027-01-28", [{ description: "Работы", minor: String(1_000 + next(300_000)), vat: "domestic" }]);
    if (!provisional && next(2)) {
      seen.late++;
      imported("2026-12");
      if (next(2)) {
        const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 }).catch(() => null);
        if (preview?.documents.length) {
          await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-28", resultMinor: preview.quotaMinor, confirmation: preview.token });
          seen.amended++;
        }
      }
    }
    if (provisional && next(2)) await recordFiling(call, "303", 2026, 4, null, next(2) ? "in" : "out");
    // Reconciled before posting (the books are counted from the documents), then posted.
    const result = await call("books.reconcile");
    const open = result.differences.filter((row: any) => row.explained === null);
    // The one known defect of the calculation (not fixed here): a client's advance — paid above an invoice, or left by a
    // correction after the payment — is counted as IRPF income. Then, and only then, the income differs by exactly it.
    const advance = (await call("settlements.balances")).reduce((sum: bigint, row: any) => sum + BigInt(row.advanceMinor), 0n);
    const euros = (text: string) => BigInt(text.replace(/[^0-9,−-]/gu, "").replace("−", "-").replace(",", ""));
    if (advance > 0n && open.length) {
      seen.advance++;
      assert.ok(open.every((row: any) => row.area === "IRPF" && row.title.startsWith("доход") && euros(row.calc) - euros(row.book) === advance),
        `история ${round}: аванс ${advance}, расхождения ${JSON.stringify(open)}`);
    } else {
      assert.deepEqual([result.check.problems, open], [[], []], `история ${round}`);
    }
    for (const row of result.differences) reasons[`${row.area}: ${row.explained}`] = (reasons[`${row.area}: ${row.explained}`] ?? 0) + 1;
    seen.explained += result.differences.length;
    if (result.ok) seen.green++;
    await call("books.post");
    assert.deepEqual(await call("books.post"), { added: 0 }, `история ${round}: повтор`);
    assert.deepEqual(await call("books.check"), { ok: true, problems: [], pending: [] }, `история ${round}: страж`);
    const rows = db.prepare("SELECT body FROM ledger_books_entries ORDER BY seq").all().map(row => JSON.parse(String(row.body)));
    db.exec("DELETE FROM ledger_books_entries");
    await call("books.post");
    const again = db.prepare("SELECT body FROM ledger_books_entries ORDER BY seq").all().map(row => JSON.parse(String(row.body)));
    // What stands for each document: the net of its standing entries, the same however it was posted.
    const nets = (list: any[]) => {
      const sums = new Map<string, bigint[]>();
      for (const row of list) {
        const key = `${row.book}|${row.document}|${row.period.year}-${row.period.quarter}`;
        const was = sums.get(key) ?? [0n, 0n, 0n, 0n];
        sums.set(key, [was[0] + BigInt(row.vat?.baseMinor ?? 0), was[1] + BigInt(row.vat?.quotaMinor ?? 0), was[2] + BigInt(row.vat?.deductibleMinor ?? 0),
          was[3] + BigInt(row.irpf?.minor ?? 0)]);
      }
      return [...sums].filter(([, value]) => value.some(item => item !== 0n)).map(([key, value]) => `${key}:${value.join("/")}`).sort();
    };
    assert.deepEqual(nets(again), nets(rows), `история ${round}: проведение не детерминировано`);
  });
  t.diagnostic(JSON.stringify({ ...seen, reasons }));
  assert.equal(seen.green + seen.advance, 200);
  assert.ok(seen.filed >= 100 && seen.provisional >= 25 && seen.late >= 30 && seen.amended >= 10 && seen.retention >= 40 && seen.rub >= 40 && seen.asset >= 70, JSON.stringify(seen));
});
