import { createRoot } from "react-dom/client";
import { useState } from "react";
import { uniqueTarget } from "../../src/core/time/calendar.ts";
import { recordInput, updateInput } from "../../src/core/registry/model.ts";
import "../../src/ui/theme/theme.css";
import { WorkScreens } from "../../src/ui/work/index.tsx";

const initial = [
  { kind: "client", id: "client", businessId: "business", name: "Синтетический клиент" },
  { kind: "project", id: "project", clientId: "client", name: "Синтетический проект", jiraInstance: "fake", jiraProjectKey: "TEST" },
  { kind: "project", id: "other-project", clientId: "client", name: "Другой проект", jiraInstance: "other", jiraProjectKey: "TEST" },
  { kind: "contract", id: "contract", clientId: "client", reference: "T-01", importedArchive: "synthetic-archive",
    conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Условие\nдоговора" } },
  { kind: "contractVersion", id: "v1", contractId: "contract", version: 1, startsOn: "2026-10-01", source: "Реестр" },
];
const jira = { instance: "fake", issueKey: "TEST-1" };
const target = { projectId: "project", contractId: "contract", taskId: "task", jira };
const targets = [
  target,
  { ...target, taskId: "task-2", jira: { instance: "fake", issueKey: "TEST-2" } },
  { ...target, projectId: "other-project", taskId: "other-task-2", jira: { instance: "other", issueKey: "TEST-2" } },
];
const tasks = targets.map((item, index) => ({
  id: item.taskId, projectId: item.projectId, jira: item.jira,
  label: ["Синтетическая задача", "Задача для привязки", "Задача другого экземпляра"][index],
}));
const date = "2026-11-02";
const instant = date + "T10:00:00Z";
const external = [
  { startedAt: instant, day: date, seconds: 300, origin: "jira", state: "submitted", target, localId: null,
    remoteId: "external", jira, needsReview: false },
  { startedAt: instant, day: date, seconds: 600, origin: "jira", state: "submitted", target: null, localId: null,
    remoteId: "review", assignmentTargets: [targets[1]], jira: { ...jira, issueKey: "TEST-2" }, needsReview: true },
  { startedAt: instant, day: date, seconds: 60, origin: "jira", state: "submitted", target: null, localId: null,
    remoteId: "unmatched", jira: { ...jira, issueKey: "TEST-3" }, needsReview: true },
];
if (location.search === "?assignment") {
  initial.push({ kind: "contract", id: "contract-2", clientId: "client", reference: "T-02" });
  tasks[1].contractIds = ["contract", "contract-2"];
  targets.push({ ...targets[1], contractId: "contract-2" });
  external[1].assignmentTargets = [targets[1], targets[3]];
  external.push({ ...external[1], remoteId: "single", jira, assignmentTargets: [target] });
}
let records = [];
let rows = [];
let calendarError;
let addError;
const calls = [];
window.ledgerTestCalls = calls;

function save(input, source, extras = {}) {
  const entry = {
    ...input, target, startedAt: instant, seconds: null, source, sourceId: null, state: "draft", remoteId: null, ...extras,
  };
  rows = [...rows.filter(row => row.id !== entry.id), entry];
  return entry;
}

const operations = {
  async calendar(input) {
    calls.push(["calendar", input]);
    if (calendarError) throw { code: calendarError };
    const displayed = rows.map(row => ({
      ...row, day: date, origin: "ledger", localId: row.id, jira, needsReview: row.state !== "submitted",
    }));
    return {
      from: input.view === "month" ? "2026-11-01" : date,
      through: input.view === "month" ? "2026-11-30" : date,
      entries: [...displayed, ...external],
      totalSeconds: 960 + displayed.filter(row => row.state === "submitted").reduce((sum, row) => sum + row.seconds, 0),
      readyToClose: false,
    };
  },
  async manual(input) { calls.push(["manual", input]); return save(input, "manual", { startedAt: input.startedAt }); },
  async timerStart(input) { calls.push(["timerStart", input]); return save(input, "timer", { state: "running" }); },
  async timerStop(input) {
    calls.push(["timerStop", input]);
    return save(rows.find(row => row.id === input.id), "timer", { state: "draft", seconds: 61 });
  },
  async meeting(input) {
    calls.push(["meeting", input]);
    return save(input, "meeting", { sourceId: input.meetingId, seconds: 120 });
  },
  async submit(input) {
    calls.push(["submit", input]);
    const entry = rows.find(row => row.id === input.id);
    return save(entry, entry.source, { state: "unknown" });
  },
  async recover(input) {
    calls.push(["recover", input]);
    const entry = rows.find(row => row.id === input.id);
    return save(entry, entry.source, { state: "submitted" });
  },
  async assign(input) {
    calls.push(["assign", input]);
    const row = external.find(item => item.remoteId === input.remoteId);
    const binding = row && uniqueTarget(() => targets, { day: input.day, taskId: input.taskId, jira: row.jira }, input.projectId, input.contractId);
    if (!binding) throw { code: "conflict", message: "Нет однозначной связи с задачей Jira." };
    Object.assign(row, { needsReview: false, target: binding });
    return binding;
  },
};

const settlements = new Map();

const territories = new Map();
function Route() {
  const [screen, setScreen] = useState("clients");
  const [registry, setRegistry] = useState(window.ledgerEmptyRegistry ? [] : initial);
  const [restricted, restrict] = useState(false);
  const [offline, setOffline] = useState(false);
  const [notices, setNotices] = useState(false);
  const registryOperations = {
    async add(input) {
      calls.push(["add", JSON.parse(JSON.stringify(input))]);
      if (addError) throw { code: addError };
      const { contentBase64, ...fields } = recordInput.parse(input);
      const record = contentBase64 ? { ...fields, sha256: "0".repeat(64), bytes: 3 } : fields;
      records = [...records, input];
      setRegistry(previous => [...previous, record]);
      return record;
    },
    async update(input) {
      calls.push(["update", JSON.parse(JSON.stringify(input))]);
      if (addError) throw { code: addError };
      const record = updateInput.parse(input);
      setRegistry(previous => previous.map(item => item.kind === record.kind && item.id === record.id ? record : item));
      return record;
    },
    // Tax audit C, item 7: the owner's mark of a Spanish business client's territory; the hint shows until it is set.
    async territory({ clientId }) {
      return { territory: territories.get(clientId) ?? null, hint: territories.get(clientId) ? null : "Подсказка по индексу адреса (синтетика)." };
    },
    async setTerritory(input) {
      calls.push(["setTerritory", input]);
      const changed = (territories.get(input.clientId) ?? null) !== input.territory;
      territories.set(input.clientId, input.territory);
      return { changed };
    },
    async file({ id }) {
      calls.push(["file", { id }]);
      return { contentBase64: records.find(record => record.id === id).contentBase64 };
    },
    // Read back from a store outside the render, so a save is visible to the read right after it.
    async settlementForContract({ contractId }) {
      return settlements.get(contractId) ?? null;
    },
    async setSettlement(input) {
      calls.push(["setSettlement", input]);
      settlements.set(input.contractId, input);
      // Mirrors the server store: one settlement record per contract, keyed by the contract id.
      const record = { kind: "settlement", id: input.contractId, ...input };
      setRegistry(previous => [...previous.filter(item => !(item.kind === "settlement" && item.id === record.id)), record]);
      return input;
    },
    async rateOn(query) {
      calls.push(["rateOn", query]);
      return null;
    },
    async closeRate({ id, endsBefore }) {
      calls.push(["closeRate", { id, endsBefore }]);
      const updated = { ...registry.find(record => record.id === id), endsBefore };
      setRegistry(previous => previous.map(record => record.id === id ? updated : record));
      return updated;
    },
  };
  return <>
    <nav aria-label="Тестовые маршруты">
      <button onClick={() => setScreen("clients")}>Маршрут клиентов</button>
      <button onClick={() => setScreen("contracts")}>Маршрут договоров</button>
      <button onClick={() => setScreen("time")}>Маршрут времени</button>
      <button onClick={() => restrict(value => !value)}>Сменить права</button>
      <button onClick={() => setOffline(value => !value)}>Сменить доступность Jira</button>
      <button onClick={() => setNotices(value => !value)}>Предупреждения Jira</button>
      <button onClick={() => { calendarError = "jira_unavailable"; }}>Ошибка календаря</button>
      <button onClick={() => { addError = "forbidden"; }}>Ошибка сохранения</button>
      {["autonomo", "employment"].map(contour => <button key={contour} onClick={() => void registryOperations.setSettlement({
        clientId: "testovyy-klient", contractId: "t-02", contour,
        currency: contour === "employment" ? "RUB" : "EUR", accountId: "synthetic-account",
      })}>Контур {contour}</button>)}
    </nav>
    <main className={window.ledgerEmptyRegistry ? "ledger-theme" : undefined}>
      <WorkScreens screen={screen} registry={{
        records: registry, canEdit: !restricted, canAccessSignedFiles: !restricted, operations: registryOperations,
        // Jira connections of the card: none yet; the form is only typed into, never saved here.
        jira: { list: async () => [], save: async () => { throw new Error("not used"); }, check: async () => { throw new Error("not used"); } },
      }} time={{
        operations, canEdit: !restricted, jiraUnavailable: offline,
        jiraNotices: notices ? [
          { clientId: "client", clientName: "Синтетический клиент", instance: "fake", kind: "failing", reason: "Jira не приняла почту и ключ" },
          { clientId: "client", clientName: "Синтетический клиент", instance: "other", kind: "disconnected", reason: "Jira не подключена" },
        ] : undefined,
        tasks,
        meetings: [{ id: "meeting", title: "Синтетическая встреча" }],
      }} />
    </main>
  </>;
}

createRoot(document.getElementById("root")).render(<Route />);
