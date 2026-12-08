// K3b, the coordinator's probe on a copy of the live data: (1) the work of a month is what the month's calculation of the
// contract counts its hours from — imported Jira worklogs with their contract (an assignment or the registry's project),
// manual entries, meetings taken into time; not a second reading of one table. (2) Closing a quarter that has not ended
// says so first in the preview. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { closedMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const quarterOf = (view: any, year: number, quarter: number) => view.years.find((row: any) => row.year === year).quarters.find((row: any) => row.quarter === quarter);
const months = async (stand: Stand) => quarterOf(await stand.call("periods.view"), 2026, 4).months.map((row: any) => [row.month, row.state, row.contracts]);
const worklog = (stand: Stand, id: string, issue: string, day: string, deleted = 0) => (stand.bb.storage.database() as any).prepare(`INSERT INTO imported_worklogs
  (instance, remote_id, source_connection, updated_at, deleted, issue_id, issue_key, space, day, seconds, started_at)
  VALUES ('syn-jira', ?, 'synthetic', 1, ?, NULL, ?, NULL, ?, 3600, NULL)`).run(id, deleted, issue, day);

/** November closed by «deal»; a second contract «deal2» of the same client, its Jira project SYN with a rate from 01.10. */
async function twoContracts(t: Parameters<typeof settlementStand>[0]) {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  for (const row of [
    { kind: "contract", id: "deal2", clientId: "client", reference: "Второй договор", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "deal2-v1", contractId: "deal2", version: 1, startsOn: "2026-10-01", source: "Синтетические условия" },
    { kind: "project", id: "pj", clientId: "client", name: "Синтетический Jira-проект", jiraInstance: "syn-jira", jiraProjectKey: "SYN" },
    { kind: "rate", id: "rate2", contractId: "deal2", projectId: "pj", minor: "5000", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null },
  ]) await stand.call("registry.add", row);
  return stand;
}

test("работа месяца — из записей Jira с договором: «1 из 2», месяц открыт; без договора и удалённая — не работа", async t => {
  const stand = await twoContracts(t);
  assert.deepEqual(await months(stand), [["2026-10", "open", null], ["2026-11", "closed", { closed: 1, total: 1 }], ["2026-12", "open", null]]);
  worklog(stand, "r1", "SYN-1", "2026-11-15");
  // No contract: the issue's project is in no registry entry. Deleted: the worklog was removed in Jira.
  worklog(stand, "r2", "ZZZ-1", "2026-12-02");
  worklog(stand, "r3", "SYN-2", "2026-12-03", 1);
  assert.deepEqual(await months(stand), [["2026-10", "open", null], ["2026-11", "open", { closed: 1, total: 2 }], ["2026-12", "open", null]]);
});

test("назначение записи Jira на договор (ledger_time_assignments) решает договор, как в расчёте месяца; назначение «без договора» — не работа", async t => {
  const stand = await twoContracts(t);
  const db = stand.bb.storage.database() as any;
  worklog(stand, "r4", "SYN-3", "2026-10-07");
  worklog(stand, "r5", "SYN-4", "2026-12-08");
  db.prepare("INSERT INTO ledger_time_assignments (instance, remote_id, task_id, project_id, contract_id) VALUES ('syn-jira', 'r5', 'SYN-4', 'pj', NULL)").run();
  assert.deepEqual(await months(stand), [["2026-10", "open", { closed: 0, total: 1 }], ["2026-11", "closed", { closed: 1, total: 1 }], ["2026-12", "open", null]]);
});

test("закрытие не закончившегося квартала: первая строка предупреждений — последний день; на следующий день её нет", async t => {
  const stand = await settlementStand(t, [], "2026-12-31T10:00:00Z");
  // 31.12.2026: the quarter's last day.
  const last = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  assert.equal(last.warnings[0], "IV квартал 2026 ещё не закончился: последний день — 31.12.2026.");
  await stand.travel("2027-01-01");
  const next = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  assert.deepEqual(next.warnings.filter((line: string) => line.includes("не закончился")), []);
  // The third quarter, ended long ago: none.
  assert.deepEqual((await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 })).warnings.filter((line: string) => line.includes("не закончился")), []);
});
