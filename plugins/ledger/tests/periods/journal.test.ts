// K3b: the period journal — the one point of freezing (spec §3 «Одна точка заморозки», «Переход»). Pure rules: what a
// follow appends given the freezes Ledger keeps today and the journal; what the guard says when they disagree.
// Literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { activeKeys, journalChecks, journalFollow, type FreezeKey, type JournalEntry } from "../../src/core/periods/journal.ts";

const filed303: FreezeKey = { key: "filed:303:2026:3", level: "quarter", period: "2026-Q3", action: "filed", on: "2026-10-20",
  ref: { store: "ledger_filed_periods", id: "303:2026:3" }, label: "Модель 303: подача записана" };
const month: FreezeKey = { key: "billing:deal:2026-11:1", level: "month", period: "2026-11", action: "closed", on: "2026-12-02",
  ref: { store: "ledger_billing_versions", id: "deal:2026-11:1" }, label: "Расчёт месяца закрыт · deal, версия 1" };
const year: FreezeKey = { key: "closed_year:2025", level: "year", period: "2025", action: "closed_year", on: "2026-03-01",
  ref: { store: "ledger_irpf_closed_years", id: "2025" }, label: "Год закрыт владельцем" };
let n = 0;
const ids = () => `e${++n}`;

test("перенос: каждая нынешняя заморозка — одна запись с причиной migration и датой своей записи; повтор ничего не добавляет", () => {
  n = 0;
  const first = journalFollow([filed303, month, year], [], { actor: "ledger", at: "2026-12-09T08:00:00.000Z", reason: "migration", newId: ids });
  assert.deepEqual(first.map(entry => [entry.key, entry.action, entry.reason, entry.at, entry.actor]), [
    ["filed:303:2026:3", "filed", "migration", "2026-10-20T00:00:00.000Z", "ledger"],
    ["billing:deal:2026-11:1", "closed", "migration", "2026-12-02T00:00:00.000Z", "ledger"],
    ["closed_year:2025", "closed_year", "migration", "2026-03-01T00:00:00.000Z", "ledger"],
  ]);
  assert.deepEqual(first[0], { id: "e1", key: "filed:303:2026:3", level: "quarter", period: "2026-Q3", action: "filed", actor: "ledger",
    at: "2026-10-20T00:00:00.000Z", reason: "migration", ref: { store: "ledger_filed_periods", id: "303:2026:3" }, label: "Модель 303: подача записана" });
  assert.deepEqual(journalFollow([filed303, month, year], first, { actor: "ledger", at: "2026-12-10T08:00:00.000Z", reason: "migration", newId: ids }), []);
});

test("действие: новая заморозка — запись владельца с его временем; снятый закрытый год — «переоткрыт»", () => {
  n = 0;
  const journal = journalFollow([year], [], { actor: "ledger", at: "2026-12-09T08:00:00.000Z", reason: "migration", newId: ids });
  const after = journalFollow([year, filed303], journal, { actor: "owner", at: "2026-12-09T10:00:00.000Z", reason: null, newId: ids });
  assert.deepEqual(after.map(entry => [entry.key, entry.action, entry.actor, entry.at, entry.reason]),
    [["filed:303:2026:3", "filed", "owner", "2026-12-09T10:00:00.000Z", null]]);
  const reopened = journalFollow([filed303], [...journal, ...after], { actor: "owner", at: "2026-12-09T11:00:00.000Z", reason: "ошибка в анкете", newId: ids });
  assert.deepEqual(reopened.map(entry => [entry.key, entry.level, entry.period, entry.action, entry.reason]),
    [["closed_year:2025", "year", "2025", "reopened", "ошибка в анкете"]]);
  assert.deepEqual([...activeKeys([...journal, ...after, ...reopened])].sort(), ["filed:303:2026:3"]);
  // Closed again: a new freeze entry for the same key.
  assert.deepEqual(journalFollow([filed303, year], [...journal, ...after, ...reopened], { actor: "owner", at: "2026-12-10T09:00:00.000Z", reason: null, newId: ids })
    .map(entry => [entry.key, entry.action]), [["closed_year:2025", "closed_year"]]);
});

test("страж: журнал и нынешние заморозки расходятся — находка с названием периода", () => {
  n = 0;
  const journal: JournalEntry[] = journalFollow([filed303], [], { actor: "ledger", at: "2026-12-09T08:00:00.000Z", reason: "migration", newId: ids });
  assert.deepEqual(journalChecks([filed303], journal), []);
  assert.deepEqual(journalChecks([filed303, month], journal), [{ period: "2026-11",
    text: "Заморозка «Расчёт месяца закрыт · deal, версия 1» (02.12.2026) не записана в журнал периода." }]);
  assert.deepEqual(journalChecks([], journal), [{ period: "III квартал 2026",
    text: "В журнале периода «Модель 303: подача записана» (20.10.2026) действует, а заморозки в Ledger больше нет." }]);
});
