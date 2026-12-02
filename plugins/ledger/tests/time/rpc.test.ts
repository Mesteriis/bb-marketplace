import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { infer as Infer } from "zod";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { resolveLedgerTarget } from "../../src/adapters/bb/composition/time.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import { registerTimeRpc } from "../../src/adapters/bb/time/rpc.ts";
import type { Actor } from "../../src/core/registry/model.ts";
import type { RemoteWorklog, ResolveTarget, timeSchemas } from "../../src/core/time/contract.ts";
import { setup } from "../server/fixture.ts";

test("BB resolves an ambiguous Jira write by correlation and counts the worklog once", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const remote: RemoteWorklog[] = [];
  let writes = 0;
  registerTimeRpc(bb, {
    now: () => new Date("2026-10-12T10:00:00Z"),
    timeZone: "Europe/Madrid",
    resolve: ({ taskId }) => taskId === "task-1"
      ? [{ projectId: "itq-web", contractId: "itq-2026", taskId, jira: { instance: "jira-itq", issueKey: "WEB-1" } }]
      : [],
    jira: {
      list: async () => remote,
      submit: async draft => {
        writes++;
        remote.push({
          ...draft.jira, remoteId: "w-1", correlationId: draft.id, updatedAt: 1791799200000,
          startedAt: draft.startedAt, seconds: draft.seconds,
        });
        throw new Error("Response lost after Jira committed");
      },
    },
  });
  const call = harness.behavior.callRpc;
  await call("time.manual", {
    id: "entry-1", taskId: "task-1", startedAt: "2026-10-12T08:00:00Z", seconds: 1800, comment: "Review",
  });
  const unknown = await call("time.submit", { id: "entry-1" }) as { state: string };
  assert.equal(unknown.state, "unknown");
  const pending = await call("time.calendar", { view: "today" }) as {
    totalSeconds: number; readyToClose: boolean; entries: { state: string; localId: string }[];
  };
  assert.deepEqual([pending.totalSeconds, pending.readyToClose], [1800, false]);
  assert.deepEqual(pending.entries.map(({ state, localId }) => [state, localId]), [["unknown", "entry-1"]]);
  const recovered = await call("time.recover", { id: "entry-1" }) as { state: string; remoteId: string };
  assert.deepEqual([recovered.state, recovered.remoteId], ["submitted", "w-1"]);
  await call("time.submit", { id: "entry-1" });
  const calendar = await call("time.calendar", { view: "today" }) as { totalSeconds: number; entries: unknown[] };
  assert.equal(writes, 1);
  assert.equal(calendar.entries.length, 1);
  assert.equal(calendar.totalSeconds, 1800);
});

test("the month exposes unresolved external work until one dated project and contract are selected", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const jira = { instance: "jira-itq", issueKey: "OPS-8" };
  const queriedDays: string[] = [];
  let extraContract = false;
  registerTimeRpc(bb, {
    now: () => new Date("2026-10-31T23:30:00Z"),
    timeZone: "Europe/Madrid",
    resolve: ({ day, taskId }) => {
      queriedDays.push(day);
      const targets = ["itq-ops", "itq-services"].map(projectId => ({
        projectId, contractId: day === "2026-11-01" ? "november" : "october",
        taskId: taskId ?? "task-8", jira,
      }));
      if (extraContract) targets.push({ ...targets[0], contractId: "extra" });
      return targets;
    },
    jira: {
      list: async () => [{
        ...jira, remoteId: "88", correlationId: null, updatedAt: 1793489400000,
        startedAt: "2026-10-31T23:30:00Z", seconds: 900,
      }],
      submit: async () => assert.fail("This is an external worklog"),
    },
  });
  const call = harness.behavior.callRpc;
  const before = await call("time.calendar", { view: "month" }) as {
    from: string; through: string; totalSeconds: number; readyToClose: boolean;
    entries: { origin: string; target: unknown; needsReview: boolean }[];
  };
  assert.deepEqual([before.from, before.through, before.totalSeconds, before.readyToClose],
    ["2026-11-01", "2026-11-30", 900, false]);
  assert.deepEqual(before.entries.map(row => [row.origin, row.target, row.needsReview]), [["jira", null, true]]);
  await assert.rejects(call("time.manual", {
    id: "ambiguous", taskId: "task-8", startedAt: "2026-10-31T23:30:00Z", seconds: 60, comment: "",
  }), /однозначный проект/);
  const target = await call("time.assign", { ...jira, remoteId: "88", taskId: "task-8", projectId: "itq-ops", day: "2026-11-01" });
  assert.deepEqual(target, { projectId: "itq-ops", contractId: "november", taskId: "task-8", jira });
  const after = await call("time.calendar", { view: "today" }) as typeof before;
  assert.equal(after.readyToClose, true);
  assert.deepEqual(after.entries.map(row => row.target), [target]);
  extraContract = true;
  const withSecondContract = await call("time.calendar", { view: "today" }) as typeof before;
  assert.deepEqual(withSecondContract.entries.map(row => [row.target, row.needsReview]), [
    [{ projectId: "itq-ops", contractId: "november", taskId: "task-8", jira }, false],
  ]);
  assert.ok(queriedDays.every(value => value === "2026-11-01"));
});

function externalAssignmentFixture(t: TestContext, legacy = false) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const db = bb.storage.database();
  if (legacy) db.exec(`
    CREATE TABLE ledger_time_assignments (
      instance TEXT NOT NULL, remote_id TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT NOT NULL,
      PRIMARY KEY (instance, remote_id)
    ) STRICT;
    INSERT INTO ledger_time_assignments VALUES ('jira', '88', 'EDGR-7', 'gold');
  `);
  const issue = { instance: "jira", issueKey: "EDGR-7" };
  let day = "2026-11-10";
  let contracts = ["main"];
  const dependencies = {
    timeZone: "UTC",
    resolve: () => contracts.map(contractId => ({ projectId: "gold", contractId, taskId: "EDGR-7", jira: issue })),
    jira: {
      list: async () => [{
        ...issue, remoteId: "88", correlationId: null, updatedAt: 1794304800000,
        startedAt: `${day}T10:00:00Z`, seconds: 900,
      }],
      submit: async () => assert.fail("This is an external worklog"),
    },
  };
  registerTimeRpc(bb, dependencies);
  let active = harness;
  t.after(async () => { if (active !== harness) await active.lifecycle.dispose(); });
  return {
    assign: (contractId?: string) => active.behavior.callRpc("time.assign", {
      ...issue, remoteId: "88", taskId: "EDGR-7", projectId: "gold", day,
      ...(contractId === undefined ? {} : { contractId }),
    }),
    calendar: async () => await active.behavior.callRpc("time.calendar", { view: "today", anchor: day }) as
      Infer<typeof timeSchemas["time.calendar"]["output"]>,
    move() { day = "2026-11-11"; contracts = ["extra"]; },
    enableExtra() { contracts = ["main", "extra"]; },
    async reload() {
      ({ harness: active } = await active.lifecycle.reload(host => { registerTimeRpc(host, dependencies); }));
    },
  };
}

test("the calendar never replaces the assigned contract when a Jira worklog moves", async t => {
  const { assign, calendar, move } = externalAssignmentFixture(t);
  assert.deepEqual(await assign(), {
    projectId: "gold", contractId: "main", taskId: "EDGR-7", jira: { instance: "jira", issueKey: "EDGR-7" },
  });
  move();
  const result = await calendar();
  assert.deepEqual(result.entries.map(row => [row.day, row.target, row.needsReview]), [["2026-11-11", null, true]]);
  assert.equal(result.readyToClose, false);
});

test("an assignment from the old table requires review until reconfirmed", async t => {
  const { assign, calendar, reload } = externalAssignmentFixture(t, true);
  await reload();
  const old = await calendar();
  await assign();
  const confirmed = await calendar();
  assert.deepEqual(old.entries.map(row => [row.target, row.needsReview]), [[null, true]]);
  assert.deepEqual(confirmed.entries.map(row => [row.target?.contractId, row.needsReview]), [["main", false]]);
});

test("time.assign requires an explicit valid contract when two contracts apply", async t => {
  const { assign, calendar, enableExtra } = externalAssignmentFixture(t);
  enableExtra();
  await assert.rejects(assign(), { code: "invalid", message: "Выберите договор для списания." });
  await assert.rejects(assign("unknown"), { code: "invalid" });
  assert.deepEqual(await assign("extra"), {
    projectId: "gold", contractId: "extra", taskId: "EDGR-7", jira: { instance: "jira", issueKey: "EDGR-7" },
  });
  const result = await calendar();
  assert.deepEqual(result.entries.map(row => [row.target?.contractId, row.needsReview]), [["extra", false]]);
});

test("локальные записи сохраняют выбранный договор на день события", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  harness.sdk.stub("plugins.callRpc", () => ({ meeting: { recordingStartedAt: 1791799200000,
    endedAt: 1791799500000, durationSec: 300 } }));
  registerTimeRpc(bb, {
    timeZone: "UTC", now: () => new Date("2026-10-12T10:00:00Z"),
    resolve: ({ day }) => (day === "2026-10-12" ? ["a", "b"] : ["a"]).map(contractId =>
      ({ projectId: "p", contractId, taskId: "local", jira: null })),
    jira: { list: async () => [], submit: async () => assert.fail() },
  });
  const base = { projectId: "p", taskId: "local", comment: "", contractId: "b" };
  for (const [method, input] of [
    ["time.manual", { id: "manual", startedAt: "2026-10-12T10:00:00Z", seconds: 60 }],
    ["time.timerStart", { id: "timer" }],
    ["time.meeting", { id: "meeting", meetingId: "m" }],
  ] as const) {
    const saved = await harness.behavior.callRpc(method, { ...base, ...input }) as { target: { contractId: string } };
    assert.equal(saved.target.contractId, "b");
    await assert.rejects(harness.behavior.callRpc(method, { ...base, ...input, contractId: "a" }), { code: "conflict" });
  }
  await assert.rejects(harness.behavior.callRpc("time.manual", { ...base, id: "late", seconds: 60,
    startedAt: "2026-10-13T10:00:00Z" }), { code: "conflict" });
});

test("the calendar flags a Jira worklog with two rated contracts for the same project", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const storage = bb.storage.database();
  const registry = createRegistryStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  });
  const owner: Actor = { id: "owner", role: "owner" };
  registry.add(owner, { kind: "business", id: "office", name: "Офис" });
  registry.add(owner, { kind: "client", id: "itq", businessId: "office", name: "ITQ" });
  registry.add(owner, {
    kind: "project", id: "gold", clientId: "itq", name: "Gold", jiraInstance: "jira", jiraProjectKey: "EDGR",
  });
  for (const id of ["main", "extra"]) {
    registry.add(owner, { kind: "contract", id, clientId: "itq", reference: id });
    registry.add(owner, {
      kind: "rate", id, contractId: id, projectId: "gold", startsOn: "2026-09-01", endsBefore: null,
      minor: "10000", unit: "hour", currency: "EUR", source: "Тестовая ставка",
    });
  }
  const day = "2026-11-10";
  const jira = { instance: "jira", issueKey: "EDGR-7" };
  const workspace = await rpc("workspace.time", { token, on: day, taskId: "EDGR-7" });
  assert.deepEqual(workspace, {
    targets: [
      { target: { projectId: "gold", contractId: "extra", taskId: "EDGR-7", jira } },
      { target: { projectId: "gold", contractId: "main", taskId: "EDGR-7", jira } },
    ],
  });

  const calendarHost = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => calendarHost.harness.lifecycle.dispose());
  registerTimeRpc(calendarHost.bb, {
    timeZone: "UTC",
    resolve: resolveLedgerTarget(registry, owner),
    jira: {
      list: async () => [{
        ...jira, remoteId: "7", correlationId: null, updatedAt: 1794304800000,
        startedAt: "2026-11-10T10:00:00Z", seconds: 900,
      }],
      submit: async () => assert.fail("Calendar must only read"),
    },
  });
  const calendar = await calendarHost.harness.behavior.callRpc("time.calendar", { view: "month", anchor: day }) as
    Infer<typeof timeSchemas["time.calendar"]["output"]>;
  assert.equal(calendar.readyToClose, false);
  assert.deepEqual(calendar.entries[0]?.assignmentTargets, [
    { projectId: "gold", contractId: "extra", taskId: "EDGR-7", jira },
    { projectId: "gold", contractId: "main", taskId: "EDGR-7", jira },
  ]);
  assert.deepEqual(calendar.entries.map(({ origin, target, needsReview }) => [origin, target, needsReview]), [
    ["jira", null, true],
  ]);
});

test("timer survives host reload and counts only after explicit submission", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  let active = harness;
  t.after(() => active.lifecycle.dispose());
  let now = new Date("2026-10-12T10:00:00Z");
  const config = {
    now: () => now,
    timeZone: "UTC",
    resolve: () => [{ projectId: "internal", contractId: "internal-2026", taskId: "task-1", jira: null }],
    jira: { list: async () => [], submit: async () => assert.fail("Local work must stay local") },
  };
  let call = harness.behavior.callRpc;
  const input = { id: "timer", taskId: "task-1", comment: "Implementation" };
  registerTimeRpc(bb, config);
  await call("time.timerStart", input);
  await assert.rejects(call("time.timerStart", { ...input, id: "other" }), /уже запущен/);
  ({ harness: active } = await harness.lifecycle.reload(host => { registerTimeRpc(host, config); }));
  call = active.behavior.callRpc;
  await assert.rejects(call("time.timerStop", { id: "timer" }), /Длительность/);
  now = new Date("2026-10-12T10:07:03Z");
  const draft = await call("time.timerStop", { id: "timer" }) as { seconds: number; state: string };
  assert.deepEqual([draft.seconds, draft.state], [423, "draft"]);
  assert.deepEqual(await call("time.timerStop", { id: "timer" }), draft);
  const submitted = await call("time.submit", { id: "timer" }) as { seconds: number; state: string };
  assert.deepEqual([submitted.seconds, submitted.state], [423, "submitted"]);
});

test("completed BB recording becomes one draft, even when requested twice", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  harness.sdk.stub("plugins.callRpc", ({ pluginId, method, input }: { pluginId: string; method: string; input: unknown }) => {
    assert.deepEqual([pluginId, method, input], ["meetings", "meetings.get", { id: "mtg_synthetic" }]);
    return { meeting: { recordingStartedAt: 1791799200000, endedAt: 1791799500000, durationSec: 299.8 } };
  });
  registerTimeRpc(bb, {
    timeZone: "UTC",
    resolve: () => [{ projectId: "internal", contractId: "internal-2026", taskId: "task-1", jira: null }],
    jira: { list: async () => [], submit: async () => assert.fail("Meeting only prepares a draft") },
  });
  const input = { id: "one", taskId: "task-1", comment: "", meetingId: "mtg_synthetic" };
  const draft = await harness.behavior.callRpc("time.meeting", input) as { seconds: number; state: string };
  // 299.8 seconds of recording round up to five whole minutes.
  assert.deepEqual([draft.seconds, draft.state], [300, "draft"]);
  assert.deepEqual(await harness.behavior.callRpc("time.meeting", input), draft);
  await assert.rejects(harness.behavior.callRpc("time.meeting", { ...input, id: "duplicate" }), /уже внесена/);
});

test("MacTower and live Jira share one identity, while the same ID in another instance stays separate", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const db = bb.storage.database();
  db.exec(`
    CREATE TABLE imported_worklogs (
      instance TEXT, remote_id TEXT, issue_key TEXT, day TEXT, seconds INTEGER,
      started_at REAL, updated_at REAL, deleted INTEGER
    );
    INSERT INTO imported_worklogs VALUES
      ('one','42','ITQ-1','2026-10-12',700,NULL,100,0),
      ('two','42','ITQ-1','2026-10-12',200,NULL,100,0),
      ('two','55',NULL,NULL,NULL,NULL,110,1);
  `);
  registerTimeRpc(bb, {
    timeZone: "UTC",
    resolve: () => [],
    jira: {
      list: async () => [{
        instance: "one", issueKey: "ITQ-1", remoteId: "42", correlationId: null,
        updatedAt: 1791799200000, startedAt: "2026-10-12T08:00:00Z", seconds: 600,
      }],
      lookup: async () => ({ status: "unconfigured" }),
      submit: async () => assert.fail("Calendar must only read"),
    },
  });
  const calendar = await harness.behavior.callRpc("time.calendar", { view: "month", anchor: "2026-10-12" }) as {
    totalSeconds: number; readyToClose: boolean; entries: { origin: string; seconds: number }[];
  };
  assert.equal(calendar.totalSeconds, 800);
  assert.equal(calendar.readyToClose, false);
  assert.deepEqual(calendar.entries.map(({ origin, seconds }) => [origin, seconds]), [["mactower", 200], ["jira", 600]]);
});

test("moving a submitted Jira worklog keeps the two day totals consistent with the month", async t => {
  const { call, move } = await submittedJiraWorklog(t);
  const original = await call("time.calendar", { view: "today", anchor: "2026-10-12" });
  assert.equal(original.totalSeconds, 1800);
  assert.equal(original.readyToClose, true);

  move();
  const oldDay = await call("time.calendar", { view: "today", anchor: "2026-10-12" });
  const newDay = await call("time.calendar", { view: "today", anchor: "2026-10-13" });
  const month = await call("time.calendar", { view: "month", anchor: "2026-10-12" });
  assert.deepEqual([oldDay.totalSeconds, newDay.totalSeconds, month.totalSeconds], [0, 1800, 1800]);
  assert.deepEqual([oldDay.readyToClose, newDay.readyToClose, month.readyToClose], [false, true, true]);
  assert.deepEqual(oldDay.entries, []);
  assert.deepEqual(month.entries.map(row => [row.day, row.remoteId]), [["2026-10-13", "w-1"]]);
});

test("Jira outage rejects the calendar read and preserves the confirmed worklog", async t => {
  const { call, setUnavailable } = await submittedJiraWorklog(t);
  const day = { view: "today", anchor: "2026-10-12" } as const;
  setUnavailable(true);
  await assert.rejects(call("time.calendar", day), /Jira unavailable/);
  setUnavailable(false);
  const result = await call("time.calendar", day);
  assert.equal(result.readyToClose, true);
  assert.deepEqual(result.entries.map(row => [row.day, row.remoteId, row.seconds]), [["2026-10-12", "w-1", 1800]]);
});

test("moving a linked Jira worklog to a day with only another contract requires review", async t => {
  const { call, move } = await submittedJiraWorklog(t, ({ day }) => [{
    projectId: "web", contractId: day === "2026-10-12" ? "main" : "extra", taskId: "task-1",
    jira: { instance: "jira-itq", issueKey: "WEB-1" },
  }]);
  const before = await call("time.calendar", { view: "today", anchor: "2026-10-12" });
  assert.deepEqual(before.entries.map(row => [row.target?.contractId, row.needsReview]), [["main", false]]);
  move();
  const after = await call("time.calendar", { view: "today", anchor: "2026-10-13" });
  assert.equal(after.readyToClose, false);
  assert.deepEqual(after.entries.map(row => [row.day, row.seconds, row.target, row.needsReview]), [
    ["2026-10-13", 1800, null, true],
  ]);
});

test("the calendar keeps a local worklog on its saved contract while that rate applies", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  let contracts = ["main"];
  registerTimeRpc(bb, {
    timeZone: "UTC",
    resolve: () => contracts.map(contractId => ({ projectId: "local", contractId, taskId: "task-1", jira: null })),
    jira: { list: async () => [], submit: async () => assert.fail("Local work must stay local") },
  });
  const call = harness.behavior.callRpc;
  await call("time.manual", {
    id: "entry-1", taskId: "task-1", startedAt: "2026-10-12T08:00:00Z", seconds: 1800, comment: "",
  });
  await call("time.submit", { id: "entry-1" });
  const calendar = async () => await call("time.calendar", { view: "today", anchor: "2026-10-12" }) as
    Infer<typeof timeSchemas["time.calendar"]["output"]>;
  contracts = ["extra", "main"];
  const valid = await calendar();
  contracts = ["extra"];
  const expired = await calendar();
  assert.deepEqual([valid.readyToClose, expired.readyToClose], [true, false]);
  assert.deepEqual(valid.entries.map(row => [row.target?.contractId, row.needsReview]), [["main", false]]);
  assert.deepEqual(expired.entries.map(row => [row.target, row.needsReview]), [[null, true]]);
});

async function submittedJiraWorklog(t: TestContext, resolve?: ResolveTarget) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const issue = { instance: "jira-itq", issueKey: "WEB-1" };
  let saved: RemoteWorklog | undefined;
  let unavailable = false;
  registerTimeRpc(bb, {
    timeZone: "UTC",
    resolve: resolve ?? (() => [{ projectId: "web", contractId: "contract", taskId: "task-1", jira: issue }]),
    jira: {
      list: async ({ from, through }) => {
        if (unavailable) throw new Error("Jira unavailable");
        const workDay = saved?.startedAt.slice(0, 10);
        return saved && workDay && workDay >= from && workDay <= through ? [saved] : [];
      },
      submit: async draft => saved = {
        ...issue, remoteId: "w-1", correlationId: draft.id, startedAt: draft.startedAt,
        updatedAt: 1791799200000, seconds: draft.seconds,
      },
    },
  });
  await harness.behavior.callRpc("time.manual", {
    id: "entry-1", taskId: "task-1", startedAt: "2026-10-12T08:00:00Z", seconds: 1800, comment: "",
  });
  await harness.behavior.callRpc("time.submit", { id: "entry-1" });
  return {
    call: async (method: "time.calendar", input: { view: "today" | "month"; anchor: string }) =>
      await harness.behavior.callRpc(method, input) as Infer<typeof timeSchemas["time.calendar"]["output"]>,
    move() {
      assert.ok(saved);
      saved = { ...saved, startedAt: "2026-10-13T08:00:00Z", updatedAt: 1791885600000 };
    },
    setUnavailable(value: boolean) { unavailable = value; },
  };
}

test("an imported Jira worklog follows its remote ID across days before either day is viewed", async t => {
  const { calendar } = importedJiraWorklog(t, "moved");
  const oldDay = await calendar("today", "2026-10-12");
  const newDay = await calendar("today", "2026-10-13");
  const month = await calendar("month", "2026-10-12");
  assert.deepEqual([oldDay.totalSeconds, newDay.totalSeconds, month.totalSeconds], [0, 1800, 1800]);
  assert.deepEqual([oldDay.readyToClose, newDay.readyToClose, month.readyToClose], [true, true, true]);
  assert.deepEqual(oldDay.entries, []);
  assert.deepEqual([newDay.entries, month.entries].map(rows => rows.map(row => [row.day, row.remoteId, row.origin])), [
    [["2026-10-13", "42", "jira"]], [["2026-10-13", "42", "jira"]],
  ]);
});

test("a missing remote worklog cannot be resurrected by MacTower", async t => {
  const { calendar } = importedJiraWorklog(t, "missing");
  const day = await calendar("today", "2026-10-12");
  assert.deepEqual([day.entries, day.totalSeconds, day.readyToClose], [[], 0, true]);
});

test("Jira outage exposes an unknown archive record and a fresh read clears the fallback", async t => {
  const { calendar, restore } = importedJiraWorklog(t, "offline");
  for (const view of ["today", "month"] as const) {
    const snapshot = await calendar(view, "2026-10-12");
    assert.deepEqual([snapshot.totalSeconds, snapshot.readyToClose], [0, false]);
    assert.deepEqual(snapshot.entries.map(row => [row.remoteId, row.origin, row.state, row.needsReview]),
      [["42", "mactower", "unknown", true]]);
  }
  restore();
  assert.equal((await calendar("today", "2026-10-12")).entries.length, 0);
  assert.equal((await calendar("today", "2026-10-13")).totalSeconds, 1800);
});

function importedJiraWorklog(t: TestContext, initial: "moved" | "missing" | "offline") {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  bb.storage.database().exec(`
    CREATE TABLE imported_worklogs (
      instance TEXT, remote_id TEXT, issue_key TEXT, day TEXT, seconds INTEGER,
      started_at REAL, updated_at REAL, deleted INTEGER
    );
    INSERT INTO imported_worklogs VALUES ('one','42','ITQ-1','2026-10-12',700,NULL,100,0);
  `);
  const issue = { instance: "one", issueKey: "ITQ-1" };
  const remote: RemoteWorklog = {
    ...issue, remoteId: "42", startedAt: "2026-10-13T08:00:00Z",
    seconds: 1800, updatedAt: 1791885600000, correlationId: null,
  };
  let mode = initial;
  const jira = {
    list: async ({ from, through }: { from: string; through: string }) => {
      if (mode === "offline") throw new Error("Jira unavailable");
      return mode === "moved" && from <= "2026-10-13" && through >= "2026-10-13" ? [remote] : [];
    },
    lookup: async (instance: string, remoteId: string) => {
      assert.deepEqual([instance, remoteId], ["one", "42"]);
      if (mode === "offline") throw new Error("Jira unavailable");
      return mode === "missing" ? { status: "missing" } as const : { status: "current", worklog: remote } as const;
    },
    submit: async () => assert.fail("Calendar must only read"),
  };
  registerTimeRpc(bb, {
    timeZone: "UTC", jira,
    resolve: () => [{ projectId: "web", contractId: "contract", taskId: "task-1", jira: issue }],
  });
  return {
    calendar: async (view: "today" | "month", anchor: string) =>
      await harness.behavior.callRpc("time.calendar", { view, anchor }) as Infer<typeof timeSchemas["time.calendar"]["output"]>,
    restore() { mode = "moved"; },
  };
}

for (const { timeZone, march, april } of [
  { timeZone: "Europe/Moscow", march: [0, []], april: [900, [["2026-04-01", 600], ["2026-04-01", 300]]] },
  { timeZone: "Europe/Madrid", march: [600, [["2026-03-31", 600]]], april: [300, [["2026-04-01", 300]]] },
]) {
  test(`archived worklogs at a month boundary in ${timeZone}`, async t => {
    const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
    t.after(() => harness.lifecycle.dispose());
    const db = bb.storage.database();
    db.exec(`
      CREATE TABLE imported_worklogs (
        instance TEXT, remote_id TEXT, issue_key TEXT, day TEXT, seconds INTEGER,
        started_at REAL, updated_at REAL, deleted INTEGER
      );
      INSERT INTO imported_worklogs VALUES
        ('one','known','ITQ-1','2026-04-01',600,1774992600,100,0),
        ('one','unknown','ITQ-2','2026-04-01',300,NULL,100,0);
    `);
    const snapshot = () => db.prepare("SELECT * FROM imported_worklogs ORDER BY remote_id").all();
    const before = snapshot();
    const jira = { instance: "one", issueKey: "ITQ-1" };
    const target = { taskId: "task-1", projectId: "web", contractId: "contract", jira };
    registerTimeRpc(bb, {
      timeZone,
      resolve: ({ day, jira }) => day === "2026-03-31" && jira?.issueKey === "ITQ-1" ? [target] : [],
      jira: {
        list: async () => [],
        lookup: async () => ({ status: "unconfigured" }),
        submit: async () => assert.fail("Unexpected Jira write"),
      },
    });
    const call = harness.behavior.callRpc.bind(harness.behavior);
    for (const [anchor, expected] of [["2026-03-01", march], ["2026-04-01", april]] as const) {
      const result = await call("time.calendar", { view: "month", anchor }) as Infer<typeof timeSchemas["time.calendar"]["output"]>;
      assert.deepEqual([result.totalSeconds, result.entries.map(row => [row.day, row.seconds])], expected);
    }
    if (timeZone === "Europe/Madrid") {
      const request = { ...jira, remoteId: "known", taskId: "task-1", projectId: "web", contractId: "contract" };
      await assert.rejects(call("time.assign", { ...request, day: "2026-04-01" }), { code: "not_found" });
      assert.deepEqual(await call("time.assign", { ...request, day: "2026-03-31" }), target);
    }
    assert.deepEqual(snapshot(), before);
  });
}
