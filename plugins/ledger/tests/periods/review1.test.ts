// K3b, review 1 of parts (а) and (б): the journal never refuses a freeze for its label's length; a writer writes only its
// own freeze and lets the move write the earlier ones (migration, «ledger», their own days); a repeat of the same action
// with its token is a success without a new entry, two at once write one; a month's work counts the meetings bound to the
// contract and takes its month by Ledger's time zone, as the month's calculation does. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { clipLabel, journalFollow } from "../../src/core/periods/journal.ts";
import { closedMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { setup } from "../server/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const journal = (db: any) => db.prepare("SELECT body FROM ledger_period_journal ORDER BY sequence").all().map((row: any) => JSON.parse(row.body));
const quarterOf = (view: any, year: number, quarter: number) => view.years.find((row: any) => row.year === year).quarters.find((row: any) => row.quarter === quarter);
const title255 = `Монитор ${"x".repeat(247)}`;

test("подпись записи журнала сокращается до 300 знаков с многоточием; полное название — в снимке по ссылке", () => {
  assert.equal(clipLabel("a".repeat(300)), "a".repeat(300));
  assert.equal(clipLabel("a".repeat(301)), `${"a".repeat(299)}…`);
  // Review 2, low: a pair of UTF-16 (an emoji) at the cut is not split in half.
  assert.equal(clipLabel(`${"а".repeat(298)}😀${"x".repeat(10)}`), `${"а".repeat(298)}…`);
  const label = `Списание средства «${title255}» зафиксировано: по таблице`;
  assert.equal(label.length, 301);
  const [entry] = journalFollow([{ key: "write_off:a1", level: "year", period: "2026", action: "closed", on: "2027-01-20", ref: { store: "ledger_irpf_assets", id: "a1" }, label }],
    [], { actor: "ledger", at: "2027-01-20T10:00:00.000Z", reason: "migration", newId: () => "e1" });
  assert.equal(entry.label.length, 300);
  assert.ok(entry.label.endsWith("…"));
});

test("средство с названием в 255 знаков: сохранение, 130 в архиве и списание проходят; журнал записан, сверка чиста", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await stand.call("irpf.saveAsset", { id: null, title: title255, group: "information", inServiceOn: "2026-10-05", isNew: true, source: null, costMinor: "45000" });
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: `${"н".repeat(251)}.pdf`, contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "130", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const writeOff = journal(stand.bb.storage.database()).find((row: any) => row.key.startsWith("write_off:"));
  assert.deepEqual([writeOff.label.length, writeOff.label.endsWith("…")], [300, true]);
  assert.deepEqual(await stand.call("periods.check"), { ok: true, findings: [] });
});

test("договор с самым длинным допустимым кодом (128 знаков): закрытие месяца пишет журнал полностью", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const long = `d${"x".repeat(127)}`;
  const db = stand.bb.storage.database() as any;
  await closedMonth(stand);
  // The same month closed for a contract whose id is 128 characters long, as the journal sees it.
  db.prepare("INSERT INTO ledger_billing_versions SELECT ?, month, version, json_set(body, '$.contractId', ?) FROM ledger_billing_versions WHERE contract_id='deal'").run(long, long);
  const { followJournal } = await import("../../src/adapters/bb/periods/journal.ts");
  assert.equal(followJournal(db, { actor: "owner", at: "2026-12-05T10:00:00.000Z", reason: null }), 1);
  const entry = journal(db).at(-1);
  assert.deepEqual([entry.key, entry.label], [`billing:${long}:2026-11:1`, `Расчёт месяца закрыт · ${long}, версия 1`]);
});

test("причина переоткрытия длиннее 500 знаков — понятный отказ с пределом", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const close = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: close.token });
  const reopen = await stand.call("periods.previewReopenQuarter", { year: 2026, quarter: 4 });
  await assert.rejects(stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason: "п".repeat(501), confirmation: reopen.token }),
    { code: "invalid", message: "Причина длиннее 500 знаков (сейчас 501): сократите её." });
  // Review 2, low: the length in characters, not in UTF-16 units — 251 emoji are 251 characters, written as they are.
  const reason = "😀".repeat(251);
  assert.deepEqual(await stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason, confirmation: reopen.token }), { changed: true });
  assert.equal(JSON.parse((stand.bb.storage.database() as any).prepare("SELECT body FROM ledger_period_journal ORDER BY sequence DESC LIMIT 1").get().body).reason, reason);
  const again = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: again.token });
  const second = await stand.call("periods.previewReopenQuarter", { year: 2026, quarter: 4 });
  await assert.rejects(stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason: "😀".repeat(501), confirmation: second.token }),
    { code: "invalid", message: "Причина длиннее 500 знаков (сейчас 501): сократите её." });
});

/** A profile of 5d1ee926 restored, its journal then emptied (`keep` entries left): as before the move or after it failed. */
async function before(t: Parameters<typeof setup>[0], keep = 0) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const db = host.bb.storage.database() as any;
  await restore(db, decode(readFileSync(new URL("./fixtures/snapshot-5d1ee926.json", import.meta.url))));
  db.prepare("DELETE FROM ledger_period_journal WHERE sequence > ?").run(keep ? db.prepare("SELECT MIN(sequence) AS s FROM ledger_period_journal").get().s + keep - 1 : -1);
  return { db, call: (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any> };
}
const closeYear = (call: (method: string, input?: object) => Promise<any>) =>
  call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });

test("писатель раньше переноса (или после упавшего): прежние заморозки — переносом (migration, ledger, свои даты), своя — от владельца", async t => {
  const { db, call } = await before(t);
  assert.equal(journal(db).length, 0);
  await closeYear(call);
  const entries = journal(db);
  assert.deepEqual(entries.filter((row: any) => row.reason === "migration").map((row: any) => [row.key.replace(/^write_off:.*/u, "write_off"), row.actor, row.at]).sort(), [
    ["archive:decl100", "ledger", "2027-01-20T00:00:00.000Z"], ["archive:decl130", "ledger", "2027-01-20T00:00:00.000Z"], ["archive:decl303", "ledger", "2027-01-20T00:00:00.000Z"],
    ["billing:deal:2026-11:1", "ledger", "2026-12-05T00:00:00.000Z"], ["closed_year:2025", "ledger", "2027-01-20T00:00:00.000Z"],
    ["filed:130:2026:4", "ledger", "2027-01-20T00:00:00.000Z"], ["filed:303:2026:4", "ledger", "2027-01-20T00:00:00.000Z"], ["write_off", "ledger", "2027-01-20T00:00:00.000Z"],
  ]);
  assert.deepEqual(entries.filter((row: any) => row.reason !== "migration").map((row: any) => [row.key, row.actor, row.at, row.reason]),
    [["closed_year:2026", "ledger-owner", "2027-02-01T10:00:00.000Z", null]]);
  assert.deepEqual(await call("periods.check"), { ok: true, findings: [] });
});

test("половина журнала удалена и приходит писатель: недостающие — переносом со своими датами, не действием владельца", async t => {
  const { db, call } = await before(t, 4);
  assert.equal(journal(db).length, 4);
  await closeYear(call);
  const entries = journal(db);
  assert.equal(entries.length, 9);
  assert.deepEqual(entries.filter((row: any) => row.actor !== "ledger").map((row: any) => row.key), ["closed_year:2026"]);
  assert.ok(entries.filter((row: any) => row.actor === "ledger").every((row: any) => row.reason === "migration" && row.at.endsWith("T00:00:00.000Z")));
});

test("повтор «Закрыть» и «Переоткрыть» тем же токеном — успех без новой записи; два сразу — одна запись", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const close = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  const both = await Promise.all([1, 2].map(() => stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: close.token })));
  assert.deepEqual(both.map(row => row.changed).sort(), [false, true]);
  assert.deepEqual(await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: close.token }), { changed: false });
  const reopen = await stand.call("periods.previewReopenQuarter", { year: 2026, quarter: 4 });
  const twice = await Promise.all([1, 2].map(() => stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason: "Ошибка", confirmation: reopen.token })));
  assert.deepEqual(twice.map(row => row.changed).sort(), [false, true]);
  assert.deepEqual(await stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason: "Ошибка", confirmation: reopen.token }), { changed: false });
  assert.deepEqual(journal(stand.bb.storage.database()).filter((row: any) => row.key === "close:2026:4").map((row: any) => row.action), ["closed", "reopened"]);
  assert.deepEqual(await stand.call("periods.check"), { ok: true, findings: [] });
});

test("две одинаковые записи подряд в журнале (уже записанные) — находка с названием периода", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const close = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: close.token });
  const db = stand.bb.storage.database() as any;
  const entry = journal(db).at(-1);
  db.prepare("INSERT INTO ledger_period_journal (id, key, body) VALUES ('dup', ?, ?)").run(entry.key, JSON.stringify({ ...entry, id: "dup" }));
  assert.deepEqual((await stand.call("periods.check")).findings, [{ period: "IV квартал 2026",
    text: "В журнале периода две записи подряд «Квартал закрыт без подачи»: закрыто дважды — проверьте, не было ли двойного действия." }]);
});

test("работа месяца: встреча, привязанная к договору, считается; запись времени 1-го числа до 01:00 по Мадриду — в новом месяце", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  const db = stand.bb.storage.database() as any;
  createTimeStore(db as ImportDatabase);
  // A meeting of 20.11 bound to contract «other».
  db.prepare(`INSERT INTO ledger_meeting_events (key, series, title, starts_at, ends_at, meeting_id, seen_at, removed) VALUES ('ev1', NULL, 'Синтетическая встреча', ?, ?, NULL, 0, 0)`)
    .run(Date.parse("2026-11-20T09:00:00Z"), Date.parse("2026-11-20T10:00:00Z"));
  db.prepare("INSERT INTO ledger_meeting_bindings (scope, subject, task_id, project_id, contract_id) VALUES ('meeting', 'ev1', 'task', 'proj', 'other')").run();
  // 30.11 23:30 UTC is 01.12 00:30 in Madrid: work of December, not of November.
  createTimeStore(db as ImportDatabase).insert({ id: "w-edge", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-30T23:30:00Z", seconds: 1800, comment: "" });
  const q4 = quarterOf(await stand.call("periods.view"), 2026, 4);
  assert.deepEqual(q4.months.map((row: any) => [row.month, row.state, row.contracts]),
    [["2026-10", "open", null], ["2026-11", "open", { closed: 1, total: 2 }], ["2026-12", "open", { closed: 0, total: 1 }]]);
});
