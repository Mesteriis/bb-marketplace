// K3d-1 (spec §7.3): the closed date of IRPF (`irpf.rules`, F11, the threshold's versions, the reopening's release) is one
// calculation — `thresholdClosed` of the period core — and agrees with the state «Периоды» read at every border: a 303
// recorded without the archive, a 130 only in the archive, a quarter closed without filing, a year closed and reopened.
// Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { periodGate } from "../../src/core/periods/gate.ts";
import { thresholdClosed } from "../../src/core/periods/state.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K3d-1: копии расчёта закрытой даты нет — `irpf` считает её `thresholdClosed` ядра периодов", () => {
  const lowValue = readFileSync(new URL("../../src/core/irpf/low-value.ts", import.meta.url), "utf8");
  const service = readFileSync(new URL("../../src/adapters/bb/irpf/service.ts", import.meta.url), "utf8");
  assert.equal(/export function closedThrough\b/u.test(lowValue), false);
  assert.equal((service.match(/thresholdClosed\(/gu) ?? []).length, 2);
});

test("K3d-1: закрытая дата `irpf.rules` и единого состояния совпадают на границах", async t => {
  const s = await settlementStand(t, [], "2026-04-10T10:00:00Z");
  const db = () => s.bb.storage.database() as unknown as ImportDatabase;
  const both = async () => [(await s.call("irpf.rules")).closedThrough, thresholdClosed(stateSources(db()))];
  await recordFiling(s.call, "303", 2026, 1, "2026-04-10");
  assert.deepEqual(await both(), [null, null], "303 записан без архива");
  await s.travel("2026-07-10");
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await s.call("taxArchive.add", { kind: "document", id: "f2T", periodId: "p2T", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d2T", periodId: "p2T", model: "130", formVersion: "2026", documentId: "f2T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  assert.deepEqual(await both(), ["2026-06-30", "2026-06-30"], "130 только в архиве");
  await s.travel("2026-10-05");
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  assert.deepEqual(await both(), ["2026-06-30", "2026-06-30"], "квартал закрыт без подачи");
  await s.travel("2027-01-10");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  assert.deepEqual(await both(), ["2026-12-31", "2026-12-31"], "год закрыт");
  const reopen = await s.call("irpf.previewReopen", { year: 2026 });
  await s.call("irpf.reopenYear", { year: 2026, confirmation: reopen.token });
  assert.deepEqual(await both(), ["2026-06-30", "2026-06-30"], "год переоткрыт");
});

test("K3d-3, проверка: 130 в архиве, а строк поданной 130 нет (упавший перенос) — закрытая дата IRPF и «Периодов» одна", async t => {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  await s.call("taxArchive.add", { kind: "period", id: "p2T", taxpayerId: "biz", year: 2026, code: "2T" });
  await s.call("taxArchive.add", { kind: "document", id: "f2T", periodId: "p2T", name: "130-2T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "d2T", periodId: "p2T", model: "130", formVersion: "2026", documentId: "f2T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  db.exec("DELETE FROM ledger_filed_periods WHERE id LIKE '130:%'");
  assert.deepEqual([(await s.call("irpf.rules")).closedThrough, thresholdClosed(stateSources(db))], [null, null]);
  // Tails, move 1, item 2 (spec §7.3, the hold): a write into that quarter is refused, naming the failed move — not by a second
  // «filed»: the closed date stays by the rows (above); a quarter after it takes writes.
  const text = "Декларация 130 за II квартал 2026 в архиве AEAT, а её строки не записаны (перенос не выполнен): запись в этот квартал не принимается — перезапустите Ledger, перенос повторится.";
  const asset = (inServiceOn: string) => s.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn, isNew: true, source: null, costMinor: "25000" });
  await assert.rejects(asset("2026-05-10"), { code: "invalid", message: text });
  await assert.rejects(s.call("irpf.saveRule", { scope: "date", from: "2026-05-01", until: null, appliedFrom: null, unitLimitMinor: "50000", annualCapMinor: "2500000",
    source: "Синтетика", setBy: "owner", priority: 1, priorityBasis: "Синтетика", sphere: { groups: null, condition: "new" } }), { code: "invalid", message: text });
  const gate = periodGate(stateSources(db), "2026-05-10", "expense.create");
  assert.deepEqual([gate.kind, gate.path, gate.text], ["refuse", "Перезапустить Ledger", text]);
  assert.equal(periodGate(stateSources(db), "2026-05-10", "invoice.issue").kind, "allow", "счёт при кассовом критерии: 130 его не держит, 303 не подана");
  assert.equal((await asset("2026-07-02")).asset.inServiceOn, "2026-07-02");
});
