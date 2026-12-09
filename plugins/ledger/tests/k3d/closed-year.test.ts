// K3d-2 (spec §7.3, Н1): a closed IRPF year is one function — the rows of `ledger_irpf_closed_years` (`closedYearRows`) —
// for IRPF (`locked`, `frozenOf`, the closed date) and «Периоды» (`stateSources`); the flag «год закрыт» and a model 100 in
// the archive write the row in their own transaction. They agree at every border: closed by the owner, closed by a filed
// 100 only, reopened. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { levelStates, thresholdClosed } from "../../src/core/periods/state.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K3d-2: закрытый год читают одной функцией — `closedYearRows` — IRPF и «Периоды»", () => {
  const service = readFileSync(new URL("../../src/adapters/bb/irpf/service.ts", import.meta.url), "utf8");
  const sources = readFileSync(new URL("../../src/adapters/bb/periods/state-sources.ts", import.meta.url), "utf8");
  assert.equal(/const locked = \(year: number\) => closedYearRows\(db\)\.some\(row => row\.year === year\);/u.test(service), true);
  assert.equal((service.match(/closedYearRows\(db\)/gu) ?? []).length, 3);
  assert.equal(/closedYearRows\(db\)/u.test(sources), true);
});

test("K3d-2: IRPF и «Периоды» согласны о закрытом годе — закрыт владельцем, закрыт поданной 100, переоткрыт", async t => {
  const s = await settlementStand(t, [], "2027-01-20T10:00:00Z");
  const db = () => s.bb.storage.database() as unknown as ImportDatabase;
  const change = (year: number) => s.call("irpf.saveSettings", { ...defaultSettings(year), withholdingMinor: "1000", closed: true }).then(() => "changed",
    (error: Error) => error.message);
  const both = async (year: number) => [await s.call("irpf.rules").then(rules => rules.closedThrough), levelStates(stateSources(db()), year, 4).year,
    thresholdClosed(stateSources(db()))];
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  assert.deepEqual(await both(2026), ["2026-12-31", "closed_year", "2026-12-31"], "закрыт владельцем");
  assert.equal(await change(2026), "2026 год закрыт: решения года (подача, удержания, ставка, Россия) не меняется. Исправить — «Открыть год заново» в «IRPF» → «Решения года».");
  const preview = await s.call("irpf.previewReopen", { year: 2026 });
  await s.call("irpf.reopenYear", { year: 2026, confirmation: preview.token });
  assert.deepEqual(await both(2026), [null, "open", null], "переоткрыт");
  await s.call("taxArchive.add", { kind: "period", id: "pY", taxpayerId: "biz", year: 2025, code: "0A" });
  await s.call("taxArchive.add", { kind: "document", id: "fY", periodId: "pY", name: "100-2025.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await s.call("taxArchive.add", { kind: "declaration", id: "dY", periodId: "pY", model: "100", formVersion: "2025", documentId: "fY", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  assert.deepEqual(await both(2025), ["2025-12-31", "closed_year", "2025-12-31"], "закрыт поданной 100");
  assert.equal(await change(2025), "2025 год закрыт: решения года (подача, удержания, ставка, Россия) не меняется. Исправить — «Открыть год заново» в «IRPF» → «Решения года».");
});

test("закрытие года не выполнено (проверка K3d-2, 3): владелец читает понятный отказ, флаг и строка года не записаны", async t => {
  const s = await settlementStand(t, [], "2027-01-20T10:00:00Z");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_irpf_closed_years (year INTEGER PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL) STRICT;
    CREATE TRIGGER k3d_close_fault BEFORE INSERT ON ledger_irpf_closed_years BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END`);
  await assert.rejects(s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true }),
    { message: "2026 год не закрыт: фиксация года и заморозка списаний не выполнены, ничего не записано. Повторите закрытие; если отказ повторится, причина записана в журнал Ledger." });
  assert.deepEqual([(await s.call("irpf.settings", { year: 2026 })).closed ?? false, db.prepare("SELECT count(*) AS n FROM ledger_irpf_closed_years").get()!.n,
    levelStates(stateSources(db), 2026, 4).year], [false, 0, "open"]);
});
