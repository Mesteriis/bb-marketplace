// K3c-7 (spec §6.6): reopening a year without a filed model 100 takes off what only the year's close froze — the year's
// snapshot (as before), the write-offs of assets whose day no filed 130 covers, the threshold's dates closed only by the
// year (they follow the closed date already) — and keeps what is filed in the AEAT: the filed 130's rows, the write-offs and
// rules within its dates. The journal names what was taken off; the guard no longer names what a filing holds. A year
// closed again freezes again. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const db = (s: Stand) => s.bb.storage.database() as any;
const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" };
const methods = (s: Stand) => db(s).prepare("SELECT json_extract(body, '$.title') AS title, json_extract(body, '$.writeOff.method') AS method FROM ledger_irpf_assets ORDER BY json_extract(body, '$.inServiceOn')")
  .all().map((row: any) => [row.title, row.method ?? null]);
const version = { scope: "date", from: "2026-07-01", until: null, appliedFrom: null, unitLimitMinor: "20000", annualCapMinor: "2500000",
  source: "Синтетика: решение владельца", setBy: "owner", priority: 1, priorityBasis: "Синтетика: письмо gestoría", sphere: { groups: null, condition: "new" } };

/** Two assets of 250,00: B put to use 10.05 (a filed 130 of II covers it), A on 05.10 (only the year's close does); 2026 closed. */
async function closedYear(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  for (const [title, day] of [["Монитор B (синтетика)", "2026-05-10"], ["Монитор A (синтетика)", "2026-10-05"]]) {
    await s.call("irpf.saveAsset", { id: null, title, group: "information", inServiceOn: day, isNew: true, source: null, costMinor: "25000" });
  }
  for (const record of [
    { kind: "period", id: "p2", taxpayerId: "biz", year: 2026, code: "2T" },
    { kind: "document", id: "f2", periodId: "p2", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null },
    { kind: "declaration", id: "d2", periodId: "p2", model: "130", formVersion: "2026", documentId: "f2", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await s.call("taxArchive.add", record);
  await s.travel("2027-01-20");
  await s.call("irpf.saveSettings", { ...settings, closed: true });
  return s;
}
const reopen = async (s: Stand) => {
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  await s.call("irpf.reopenYear", { year: 2026, confirmation: preview.token });
  return preview;
};

test("переоткрытие снимает списание, которое держало только закрытие года; поданная 130 держит своё; журнал называет снятое", async t => {
  const s = await closedYear(t);
  assert.deepEqual(methods(s), [["Монитор B (синтетика)", "free"], ["Монитор A (синтетика)", "free"]]);
  // Today: a threshold version from 01.07 is refused while the year is closed (its dates closed through 31.12.2026).
  await assert.rejects(s.call("irpf.saveRule", version));
  const preview = await reopen(s);
  assert.ok(preview.text.endsWith(" Снимается: списание средства «Монитор A (синтетика)» от 05.10.2026 — его дату поданная 130 не держит; даты правил порога после 30.06.2026 открываются."), preview.text);
  assert.deepEqual(methods(s), [["Монитор B (синтетика)", "free"], ["Монитор A (синтетика)", null]]);
  const reason = "Снято переоткрытием: снимок года; списание средства «Монитор A (синтетика)» от 05.10.2026; даты правил порога после 30.06.2026 открыты (до них держат поданные 130).";
  const entries = db(s).prepare("SELECT key, body FROM ledger_period_journal ORDER BY sequence").all().map((row: any) => [row.key, JSON.parse(row.body).action, JSON.parse(row.body).reason])
    .filter((row: any) => row[1] !== "closed" && row[1] !== "filed" && row[1] !== "closed_year");
  assert.deepEqual(entries.map((row: any) => [row[0].replace(/^write_off:.*/u, "write_off:A"), row[1], row[2]]), [["closed_year:2026", "reopened", reason], ["write_off:A", "superseded", reason]]);
  // The guard: the filed 130's rows and B's write-off are held by the filing — a rule, not a discrepancy.
  assert.deepEqual(await s.call("periods.check"), { ok: true, findings: [] });
  const year = (await s.call("periods.view")).years.find((row: any) => row.year === 2026);
  assert.deepEqual(year.changed.filter((row: any) => row.kind === "reopen"), []);
});

test("переоткрытый год считается как открытый: правило порога с 01.07 сохраняется, списание A пересчитывается; закрыт снова — заморожено заново", async t => {
  const s = await closedYear(t);
  // Both free while closed: 250,00 + 250,00.
  assert.equal((await s.call("irpf.deductions", { year: 2026 })).depreciationMinor, "50000");
  await reopen(s);
  await s.call("irpf.saveRule", version);
  // A (05.10, 250,00 > 200,00) by the table: 250,00 × 26 % × 88 / 365 = 15,67; B stays free (its write-off held by the filed 130).
  assert.equal((await s.call("irpf.deductions", { year: 2026 })).depreciationMinor, "26567");
  await s.call("irpf.saveSettings", { ...settings, closed: true });
  assert.deepEqual(methods(s), [["Монитор B (синтетика)", "free"], ["Монитор A (синтетика)", "table"]]);
  assert.equal((await s.call("irpf.deductions", { year: 2026 })).depreciationMinor, "26567");
});

test("страж: остаток, который подача не держит (списание, оставленное прежней сборкой), назван", async t => {
  const s = await closedYear(t);
  await reopen(s);
  // As a build before K3c-7 left it: A's write-off stays frozen after the reopening.
  const row = db(s).prepare("SELECT id, body FROM ledger_irpf_assets WHERE json_extract(body, '$.inServiceOn') = '2026-10-05'").get();
  const body = JSON.parse(String(row.body));
  db(s).prepare("UPDATE ledger_irpf_assets SET body = ? WHERE id = ?").run(JSON.stringify({ ...body, writeOff: { method: "free", unitLimitMinor: "30000",
    ruleFrom: "2015-01-01", source: "LIS", frozenOn: "2027-01-20" } }), row.id);
  db(s).prepare("INSERT INTO ledger_period_journal (id, key, body) VALUES ('old', ?, ?)").run(`write_off:${row.id}`, JSON.stringify({ id: "old", key: `write_off:${row.id}`,
    level: "year", period: "2026", action: "closed", actor: "ledger", at: "2027-01-20T10:00:00.000Z", reason: null, ref: { store: "ledger_irpf_assets", id: String(row.id) },
    label: "Списание средства «Монитор A (синтетика)» зафиксировано: сразу" }));
  assert.deepEqual((await s.call("periods.check")).findings, [{ period: "2026",
    text: "Год 2026 переоткрыт прежней сборкой, а списание средства «Монитор A (синтетика)» от 05.10.2026 осталось зафиксированным, хотя поданная 130 его дату не держит: снимите остатки закрытия года в «Периодах» — предпросмотр назовёт, как изменятся вычеты." }]);
});

test("запуск не снимает остаток прежней сборки (K3c-7, проверка): списание остаётся, страж называет его", async t => {
  const plugin = (await import("../../server.ts")).default;
  const s = await closedYear(t);
  await reopen(s);
  const row = db(s).prepare("SELECT id, body FROM ledger_irpf_assets WHERE json_extract(body, '$.inServiceOn') = '2026-10-05'").get();
  const body = JSON.parse(String(row.body));
  db(s).prepare("UPDATE ledger_irpf_assets SET body = ? WHERE id = ?").run(JSON.stringify({ ...body, writeOff: { method: "free", unitLimitMinor: "30000",
    ruleFrom: "2015-01-01", source: "LIS", frozenOn: "2027-01-20" } }), row.id);
  const started = await (s as any).harness.lifecycle.reload((next: any) => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json()).token;
  const check = await started.harness.behavior.callRpc("periods.check", { token }) as any;
  assert.equal(check.findings.length, 1);
  const own = started.bb.storage.database() as any;
  assert.deepEqual(own.prepare("SELECT json_extract(body, '$.inServiceOn') AS day, json_extract(body, '$.writeOff.method') AS method FROM ledger_irpf_assets ORDER BY day").all()
    .map((item: any) => [item.day, item.method ?? null]), [["2026-05-10", "free"], ["2026-10-05", "free"]]);
});

test("п. 2 проверки: токен переоткрытия привязан к составу снятия — 130 за IV внесена после предпросмотра — «предпросмотр устарел»", async t => {
  const s = await closedYear(t);
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  for (const record of [{ kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" },
    { kind: "document", id: "f4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null },
    { kind: "declaration", id: "d4", periodId: "p4", model: "130", formVersion: "2026", documentId: "f4", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null }]) await s.call("taxArchive.add", record);
  await assert.rejects(s.call("irpf.reopenYear", { year: 2026, confirmation: preview.token }), { message: "Предпросмотр открытия года устарел: посмотрите его снова." });
});

test("п. 3 проверки: предпросмотр переоткрытия говорит, что правка порога и средств пересчитает вычеты этого и следующих лет", async t => {
  const s = await closedYear(t);
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  assert.ok(preview.text.includes(" После переоткрытия правка правил порога и средств пересчитает вычеты 2026 и следующих лет, расходы модели 100 и цель модели 130."), preview.text);
});
