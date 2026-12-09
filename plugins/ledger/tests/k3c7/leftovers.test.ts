// K3c-7 review, item 1: an update recalculates nothing silently. A year reopened by a build before K3c-7 keeps write-offs
// no filing holds (A, C); the first start of this build changes no answer; the guard names the leftover with its year and
// assets and the way: «Снять остатки закрытия года» on «Периоды», whose preview names each write-off and the figures before
// and after. The reviewer's stand (review-probes-k3c3/r7, `rule-after-reopen`); literals from its experiment, checked by hand:
// C 280,00 × 26 % × 57 / 365 = 11,37; expenses 2026 1 433,92 − 280,00 + 11,37 = 1 165,29; 2027 780,00 + 72,80 = 852,80.
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../server.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Call = (method: string, input?: object) => Promise<any>;
const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" };
const rule = { scope: "date", from: "2026-07-01", until: null, appliedFrom: null, unitLimitMinor: "26000", annualCapMinor: "2500000",
  source: "Синтетика", setBy: "owner", priority: 1, priorityBasis: "Синтетика", sphere: { groups: null, condition: "new" } };
const figures = async (call: Call) => {
  const d2026 = await call("irpf.deductions", { year: 2026 });
  const c = d2026.depreciation.find((row: any) => row.asset.title === "C");
  return [(await call("irpf.annual", { year: 2026 })).expensesMinor, c.method, c.yearMinor, (await call("irpf.deductions", { year: 2027 })).depreciationMinor];
};

/** The base as 97eb0045 leaves it: the year closed and reopened, A and C still frozen (law, at once), then a version of 260,00 from 01.07. */
async function leftover(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await s.issue("2026-12-05", [{ description: "Работы", minor: "500000", vat: "domestic" }]);
  for (const [title, day, cost] of [["B", "2026-05-10", "25000"], ["A", "2026-10-05", "25000"], ["C", "2026-11-05", "28000"], ["L", "2026-03-01", "300000"]]) {
    await s.call("irpf.saveAsset", { id: null, title, group: "information", inServiceOn: day, isNew: true, source: null, costMinor: cost });
  }
  for (const record of [{ kind: "period", id: "p2", taxpayerId: "biz", year: 2026, code: "2T" },
    { kind: "document", id: "f2", periodId: "p2", name: "130.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null },
    { kind: "declaration", id: "d2", periodId: "p2", model: "130", formVersion: "2026", documentId: "f2", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null }]) await s.call("taxArchive.add", record);
  await s.travel("2027-01-20");
  await s.call("irpf.saveSettings", { ...settings, closed: true });
  const db = s.bb.storage.database() as any;
  const frozen = new Map(db.prepare("SELECT id, body FROM ledger_irpf_assets").all().map((row: any) => [JSON.parse(String(row.body)).title, row]));
  const pv = await s.call("irpf.previewReopen", { year: 2026 });
  await s.call("irpf.reopenYear", { year: 2026, confirmation: pv.token });
  // What the build before leaves: A and C keep the write-off the year's close froze, their journal keys stay closed.
  for (const title of ["A", "C"]) {
    const row: any = frozen.get(title);
    db.prepare("UPDATE ledger_irpf_assets SET body = ? WHERE id = ?").run(String(row.body), row.id);
    db.prepare("INSERT INTO ledger_period_journal (id, key, body) VALUES (?, ?, ?)").run(`old-${title}`, `write_off:${row.id}`, JSON.stringify({ id: `old-${title}`,
      key: `write_off:${row.id}`, level: "year", period: "2026", action: "closed", actor: "ledger", at: "2027-01-20T10:00:00.000Z", reason: null,
      ref: { store: "ledger_irpf_assets", id: String(row.id) }, label: `Списание средства «${title}» зафиксировано: сразу` }));
  }
  await s.call("irpf.saveRule", rule);
  return s;
}
const restart = async (t: Parameters<typeof settlementStand>[0], s: any) => {
  const started = await s.harness.lifecycle.reload((next: any) => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json()).token;
  const call: Call = (method, input = {}) => started.harness.behavior.callRpc(method, { token, ...input }) as Promise<any>;
  await call("periods.check");
  return call;
};
const text = "Год 2026 переоткрыт прежней сборкой, а списания средств «A» от 05.10.2026 и «C» от 05.11.2026 остались зафиксированными, хотя поданная 130 их даты не держит: "
  + "снимите остатки закрытия года в «Периодах» — предпросмотр назовёт, как изменятся вычеты.";

test("первый запуск новой сборки ничего не пересчитывает; страж называет остаток с годом, средствами и путём", async t => {
  const s = await leftover(t);
  assert.deepEqual(await figures(s.call), ["143392", "free", "28000", "78000"]);
  const call = await restart(t, s);
  assert.deepEqual(await figures(call), ["143392", "free", "28000", "78000"]);
  assert.deepEqual((await call("periods.check")).findings, [{ period: "2026", text }]);
});

test("«Снять остатки закрытия года»: предпросмотр называет каждое списание и числа до и после; после действия — 1 165,29 / 11,37 / 852,80", async t => {
  const s = await leftover(t);
  const preview = await s.call("periods.previewReleaseYear", { year: 2026 });
  assert.deepEqual([preview.title, preview.assets, preview.figures], ["Снять остатки закрытия 2026 года",
    ["«A» от 05.10.2026: списание сразу 250,00 € — снимается", "«C» от 05.11.2026: списание сразу 280,00 € — снимается"],
    ["Вычеты 2026 года: 1 433,92 € → 1 165,29 €", "Вычеты 2027 года: 780,00 € → 852,80 €", "Расходы модели 100 за 2026: 1 433,92 € → 1 165,29 €",
      // K3d, item 1 (review r2 of K3c-7): the target of 130 when it changes.
      "Цель модели 130 за 2026, расходы: 1 433,92 € → 1 165,29 €"]]);
  // No undo: a later close of the year freezes by the rules in force; the earlier write-off does not come back.
  assert.equal(preview.note, "Год переоткрыт прежней сборкой, а эти списания остались зафиксированными, хотя поданная 130 их даты не держит. После снятия они считаются по действующим правилам порога. "
    + "Отмены нет: повторное закрытие года заморозит списания по действующим правилам, прежнее списание не вернётся.");
  await assert.rejects(s.call("periods.releaseYear", { year: 2026, confirmation: "0".repeat(64) }), { code: "conflict" });
  assert.deepEqual(await s.call("periods.releaseYear", { year: 2026, confirmation: preview.token }), { changed: true });
  // A repeat with the same token (a double click): a success without a change, as the quarter's close and reopening answer.
  assert.deepEqual(await s.call("periods.releaseYear", { year: 2026, confirmation: preview.token }), { changed: false });
  assert.deepEqual(await figures(s.call), ["116529", "table", "1137", "85280"]);
  assert.deepEqual(await s.call("periods.check"), { ok: true, findings: [] });
  const last = JSON.parse(String((s.bb.storage.database() as any).prepare("SELECT body FROM ledger_period_journal WHERE key LIKE 'write_off:%' ORDER BY sequence DESC LIMIT 1").get().body));
  assert.deepEqual([last.action, last.actor, last.reason], ["superseded", "ledger-owner",
    "Сняты остатки закрытия 2026 года: списание средства «A» от 05.10.2026; списание средства «C» от 05.11.2026. Вычеты 2026 года: 1 433,92 € → 1 165,29 €."]);
});
