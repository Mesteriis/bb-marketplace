// Review 2 of K2a, 3: the reviewer's wide property through the RPC (ported from review-probes-k2a-2/t/wide-property.mjs and
// wide-accrual.mjs). One random autónomo history: retention on any regime (also without IVA, 15 % or 7 %), invoices at
// 21/10/4 %, to the EU and outside it, a suplido, payments whole or in part, bank fees kept from a payment, an attempted
// overpayment, a Spanish purchase with a share of 50/30/100 %, an EU purchase by reverse charge, an expense in USD at the
// owner's rate, one in RUB without a rate, a fixed asset, corrections and voids before and after the filing, the filing
// recorded or a provisional list, a MacTower sale imported late with or without its rectificativa. The caller checks
// the reconciliation against what the history knows: the calculation's known defects with their exact amounts.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { generator } from "../spain-tax/archive-profile.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { recordFiling, rectify } from "../settlements/filing.ts";

const day = (from: string, plus: number) => new Date(Date.parse(`${from}T00:00:00Z`) + plus * 86_400_000).toISOString().slice(0, 10);
const money = (minor: bigint) => `${minor < 0n ? "-" : ""}${(minor < 0n ? -minor : minor) / 100n}.${String((minor < 0n ? -minor : minor) % 100n).padStart(2, "0")}`;
export const euros = (text: string) => BigInt(text.replace(/[^0-9,−-]/gu, "").replace("−", "-").replace(",", ""));

export type WideHistory = {
  reconcile: any; call: (method: string, input?: object) => Promise<any>;
  /** The calculation's known defects in this history: a client's advance; a fee's share of the income and the fee as a
   *  cost; an invoice whose base is not below what is paid (retention without IVA) — the cash it takes for income. */
  advance: bigint; feeIncome: bigint; feeExpense: bigint; retentionGap: bigint;
  /** The expected amounts above are exact only when nothing else touched the paid invoices. */
  simple: boolean;
  /** An invoice the calculation leaves out of its shares (base ≥ what the client pays). */
  skipped: boolean;
  counts: Record<string, number>;
};

export async function wideHistory(t: TestContext, seed: number, criterion: "cash" | "accrual"): Promise<WideHistory> {
  const next = generator(seed);
  const counts: Record<string, number> = {};
  const seen = (name: string) => { counts[name] = (counts[name] ?? 0) + 1; };
  const stand = await settlementStand(t, [], "2026-10-02T10:00:00Z");
  const { call } = stand;
  if (criterion === "accrual") for (const year of [2026, 2027]) await call("irpf.saveSettings", { ...defaultSettings(year), incomeCriterion: "accrual" });
  let receipt = 0;
  const receive = async (date: string, minor: bigint) => {
    const id = `w${++receipt}`;
    const content = `id,date,amount,currency,description\n${id},${date},${money(minor)},EUR,Synthetic client payment\n`;
    const preview = await call("accounts.previewImport", { id: stand.account, format: "csv", content });
    await call("accounts.applyImport", { id: stand.account, format: "csv", content, confirmation: preview.token });
    return id;
  };
  const retention = next(3) === 0;
  if (retention) {
    seen("retention");
    await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: next(2) ? "15" : "7" });
  }
  const invoices: { vat: string; rate?: string; inv: any; special?: boolean }[] = [];
  for (const on of Array.from({ length: 1 + next(4) }, () => day("2026-10-02", next(70))).sort()) {
    await stand.travel(on);
    const vat = ["domestic", "domestic", "eu_b2b", "non_eu"][next(4)];
    const rate = vat === "domestic" ? ["21", "21", "10", "4"][next(4)] : undefined;
    invoices.push({ vat, rate, inv: await stand.issue(on, [{ description: "Работы", minor: String(1_000 + next(500_000)), vat, ...rate ? { rate } : {} }] as never) });
  }
  let suplido: any = null;
  if (next(4) === 0) {
    await call("expenses.create", { clientId: "client", expense: { projectId: "_general", id: "s-1", supplier: "Синтетический перевозчик", category: "other",
      date: "2026-11-03", minor: "10000", currency: "EUR", basis: "Оплачено от имени клиента по его поручению" } });
    await stand.travel("2026-12-01");
    suplido = await stand.issue("2026-12-01", [{ description: "Honorarios", minor: String(10_000 + next(200_000)), vat: "domestic", rate: "21" },
      { description: "Billete a cargo del cliente", minor: "10000", vat: "client", compensation: { projectId: "_general", expenseId: "s-1" }, compensationKind: "suplido" }] as never)
      .catch(() => null);
    if (suplido) seen("suplido");
  }
  await stand.travel("2026-12-14");
  let simple = true;
  let skipped = false;
  let feeIncome = 0n;
  let feeExpense = 0n;
  let retentionGap = 0n;
  const baseOf = (inv: any) => BigInt(inv.baseMinor ?? inv.lines[0].minor);
  for (const [index, row] of invoices.entries()) {
    const total = BigInt(row.inv.totalMinor);
    const mode = next(4);
    if (mode === 0) continue;
    if (retention && baseOf(row.inv) > total) skipped = true;
    if (mode === 1 && index === 0) {
      const part = total > 2000n ? 1000n : total;
      await stand.pay(await receive("2026-12-12", part), [{ invoiceId: row.inv.id, minor: String(part) }]).catch(() => undefined);
      row.special = true;
      if (baseOf(row.inv) >= total) simple = false;
      continue;
    }
    const fee = mode === 3 && !retention ? BigInt(100 + next(4_900)) : 0n;
    const paid = await stand.pay(await receive("2026-12-13", total - fee), [{ invoiceId: row.inv.id, minor: String(total) }], String(fee)).catch(() => null);
    if (!paid) {
      simple = false;
      continue;
    }
    if (fee || baseOf(row.inv) >= total) row.special = true;
    if (fee) {
      seen("fee");
      feeExpense += fee;
      feeIncome += row.vat !== "domestic" ? fee : fee * baseOf(row.inv) / total;
    }
    if (baseOf(row.inv) >= total && !fee) retentionGap += baseOf(row.inv) - total;
  }
  if (suplido && next(2)) {
    const total = BigInt(suplido.totalMinor);
    await stand.pay(await receive("2026-12-13", total), [{ invoiceId: suplido.id, minor: String(total) }]).catch(() => { simple = false; });
  }
  if (next(5) === 0) {
    const row = invoices.at(-1)!;
    const total = BigInt(row.inv.totalMinor);
    const over = await stand.pay(await receive("2026-12-14", total + 5_000n), [{ invoiceId: row.inv.id, minor: String(total + 5_000n) }]).catch(() => null);
    seen(over ? "overpay" : "overpayRefused");
    simple = false;
  }
  if (next(2)) {
    await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "p1", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-12-11", minor: "24200",
      currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200", ...next(2) ? { businessPercent: [50, 30, 100][next(3)] } : {} } } });
    await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "p1", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  }
  if (next(2)) {
    seen("eu");
    await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "eu1", supplier: "SYNTHCLOUD LTD", category: "other", date: "2026-11-20",
      minor: String(1_000 + next(90_000)), currency: "EUR", basis: "Cloud (sintética)" } });
    await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "eu1", regime: "eu_reverse", supplierName: "Synthcloud Ltd", country: "IE", vatNumber: "IE9999999W", reference: "SC-1" });
  }
  if (next(3) === 0) {
    const usd = await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "usd1", supplier: "SYNTHCLOUD INC", category: "other", date: "2026-11-05",
      minor: String(1_000 + next(50_000)), currency: "USD", basis: "Cloud (sintética)", fx: { rate: "0.9", on: "2026-11-05", source: "Banco de España (синтетика)" } } }).catch(() => null);
    if (usd) {
      seen("usd");
      await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "usd1", regime: "foreign_reverse", supplierName: "Synthcloud Inc", country: "US", vatNumber: null, reference: "SI-1" });
    }
  }
  if (next(3) === 0) {
    seen("rub");
    await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "rub1", supplier: "СИНТЕТИКА ООО", category: "other", date: "2026-11-21", minor: "500000",
      currency: "RUB", basis: "Сервис (синтетика)" } });
  }
  if (next(2)) {
    seen("asset");
    await call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: ["information", "furniture"][next(2)], inServiceOn: day("2026-10-01", next(60)), isNew: Boolean(next(2)),
      source: null, costMinor: String(20_000 + next(400_000)) });
  }
  if (next(2)) {
    const target = invoices[next(invoices.length)];
    if (target.special) simple = false;
    await rectify(stand, target.inv.id, "2026-12-14", "-" + String(1 + next(900))).catch(() => undefined);
  }
  if (next(2)) await call("books.post");
  await stand.travel("2027-01-20");
  const provisional = next(4) === 0;
  if (provisional) {
    seen("provisional");
    await call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
    await call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "303-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
    await call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "303", formVersion: "2026", documentId: "d4", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null });
  } else {
    seen("filed");
    await recordFiling(call, "303", 2026, 4, "2027-01-20");
    if (next(2)) await recordFiling(call, "349", 2026, 4, "2027-01-20");
  }
  if (next(2)) await call("books.post");
  await stand.travel("2027-01-28");
  for (let n = 0, m = next(3); n < m; n++) {
    const picked = invoices[next(invoices.length)];
    if (picked.special) simple = false;
    if (next(2)) {
      const input = { id: picked.inv.id.slice("manual:".length), on: "2027-01-28", reason: "Ошибка" };
      await call("invoices.previewVoid", input).then(({ token }) => call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token })).catch(() => null);
    } else await rectify(stand, picked.inv.id, "2027-01-28", "-" + String(1 + next(900))).catch(() => undefined);
  }
  if (!provisional && next(2)) {
    seen("late");
    const db = stand.bb.storage.database() as unknown as ImportDatabase;
    await call("registry.add", { kind: "contract", id: "arc", clientId: "client", reference: "C-arch", importedArchive: "arch" }).catch(() => undefined);
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, '2026-12', 'EUR', ?, x'00', 'h', x'00', 'p')").run(900 + seed % 1000, String(1_000 + next(400_000)));
    if (next(2)) {
      const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 }).catch(() => null);
      if (preview?.documents.length) {
        await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-28", resultMinor: preview.quotaMinor, confirmation: preview.token });
        seen("amended");
      }
    }
  }
  if (provisional && next(2)) await recordFiling(call, "303", 2026, 4, null, next(2) ? "in" : "out");
  const reconcile = await call("books.reconcile");
  const advance = (await call("settlements.balances")).reduce((sum: bigint, row: any) => sum + BigInt(row.advanceMinor), 0n);
  return { reconcile, call, advance, feeIncome, feeExpense, retentionGap, simple, skipped, counts };
}
