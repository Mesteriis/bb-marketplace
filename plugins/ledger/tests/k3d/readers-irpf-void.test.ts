// K3d, the inventory (review of moves 1–2, finding 3; spec §7.3): today's answers of readers before the slice that moves
// them — «130 подана» in the estimate of 100 (`declared130`, K3d-3), a closed year counted from its snapshot (`frozenOf`,
// K3d-2), the void refused by the archive (`requireVoidDay`, K3d-7). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function declare(s: Stand, code: string, model: string) {
  await s.call("taxArchive.add", { kind: "period", id: `p${code}`, taxpayerId: "biz", year: 2026, code });
  await s.call("taxArchive.add", { kind: "document", id: `f${code}`, periodId: `p${code}`, name: `${model}-${code}.pdf`, contentType: "application/pdf",
    contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: `d${code}`, periodId: `p${code}`, model, formVersion: "2026", documentId: `f${code}`, filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
}

test("`declared130` (`irpf/service.ts`, K3d-3): 130 II в архиве без суммы подачи — квартал назван поданным в авансах оценки 100", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await declare(s, "2T", "130");
  assert.deepEqual((await s.call("irpf.annual", { year: 2026 })).advances, [
    { quarter: 1, filedMinor: null, estimateMinor: "0", note: "Ещё не подан." },
    { quarter: 2, filedMinor: null, estimateMinor: "0",
      note: "Декларация 130 в архиве AEAT, сумма подачи не внесена: оценка 0,00 € — вычитать нечего; внесите платёж или результат подачи." },
    { quarter: 3, filedMinor: null, estimateMinor: "0", note: "Ещё не подан." },
    { quarter: 4, filedMinor: null, estimateMinor: null, note: "Ещё не подан." },
  ]);
});

test("`frozenOf` (`irpf/service.ts`, K3d-2): закрытый год считается из своего снимка — заметка закрытия первой", async t => {
  const s = await settlementStand(t, [], "2027-01-20T10:00:00Z");
  await s.call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  assert.equal((await s.call("irpf.annual", { year: 2026 })).notes[0],
    "Год 2026 закрыт 20.01.2027: расчёт зафиксирован при закрытии — правки анкеты и данных его не меняют. Исправить — «Открыть год заново».");
});

test("`requireVoidDay` (`invoices/store.ts`, K3d-7): 303 III в архиве до конца квартала — аннулирование датой квартала отказано", async t => {
  const s = await settlementStand(t, [], "2026-09-10T10:00:00Z");
  const invoice = await s.issue("2026-09-10", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  // A 303 lying in the archive before its quarter ended: since K3d-6b only an earlier build let one in — loaded after the
  // quarter, its record dated 20.09 as that build wrote it, the clock back on 20.09.
  await s.travel("2026-10-01");
  await declare(s, "3T", "303");
  (s.bb.storage.database() as unknown as { exec(sql: string): void }).exec("UPDATE ledger_tax_archive SET recorded_at='2026-09-20T10:00:00.000Z' WHERE period_id='p3T'");
  await s.travel("2026-09-20");
  await assert.rejects(s.call("invoices.previewVoid", { id: invoice.id.slice("manual:".length), on: "2026-09-20", reason: "Ошибка" }),
    { message: "III квартал 2026 подан (303): аннулирование — датой не раньше 01.10.2026, правкой в квартале аннулирования." });
});
