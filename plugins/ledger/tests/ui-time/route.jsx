import { createRoot } from "react-dom/client";
import "../../src/ui/theme/theme.css";
import { WorkScreens } from "../../src/ui/work/index.tsx";

// Synthetic registry and meetings only.
const registry = [
  { kind: "business", id: "business", name: "Синтетический предприниматель" },
  { kind: "client", id: "client", businessId: "business", name: "Синтетический клиент" },
  { kind: "project", id: "project", clientId: "client", name: "Синтетический проект" },
  { kind: "contract", id: "contract", clientId: "client", reference: "T-01" },
  { kind: "contract", id: "contract-2", clientId: "client", reference: "T-02" },
  { kind: "client", id: "other-client", businessId: "business", name: "Другой клиент" },
  { kind: "project", id: "other-project", clientId: "other-client", name: "Чужой проект" },
  { kind: "contract", id: "other-contract", clientId: "other-client", reference: "O-01" },
];
const target = taskId => ({ projectId: "project", contractId: "contract", taskId, jira: null });
const base = { eventKeys: [], series: null, recorded: false, minutes: 30, entry: null, meetingId: null };
const item = (key, title, startedAt, state, extra = {}) => ({
  ...base, eventKey: key, eventKeys: key ? [key] : [], subjects: [key, extra.meetingId].filter(Boolean), title, day: startedAt.slice(0, 10),
  startedAt, state, match: { kind: "matched", source: "issueKey", target: target("ABC-1") }, ...extra,
});
let items = [
  item("ev-ready", "Синк ABC-1", "2026-11-03T09:00:00.000Z", "ready", { recorded: true, meetingId: "rec-1", minutes: 28 }),
  item("ev-review", "Обзор ABC-1", "2026-11-04T10:00:00.000Z", "needsReview", { minutes: 30 }),
  item("ev-free", "Планёрка", "2026-11-05T11:00:00.000Z", "unassigned", { series: "series-plan", match: { kind: "unassigned" } }),
  item("ev-many", "Разбор ABC-1 ABC-2", "2026-11-06T12:00:00.000Z", "ambiguous", {
    match: { kind: "ambiguous", candidates: [target("ABC-1"), { ...target("ABC-2"), contractId: "contract-2" }] } }),
  item("ev-lost", "Запись пропала", "2026-11-07T13:00:00.000Z", "recordingUnavailable", { meetingId: "rec-lost", minutes: null }),
  item("ev-gone", "Снятая встреча", "2026-11-08T14:00:00.000Z", "cancelled"),
  item("ev-done", "Учтённая встреча", "2026-11-02T08:00:00.000Z", "submitted", {
    recorded: true, meetingId: "rec-done", entry: { id: "done", state: "submitted" } }),
  item("ev-skip", "Пропущенная встреча", "2026-11-01T08:00:00.000Z", "skipped"),
  item("ev-other", "Чужая встреча OTH-1", "2026-11-09T09:00:00.000Z", "ready", { recorded: true, meetingId: "rec-other",
    match: { kind: "matched", source: "issueKey", target: { projectId: "other-project", contractId: "other-contract", taskId: "OTH-1", jira: null } } }),
];
const tasksByProject = { project: [{ key: "ABC-7", title: "Встречи с клиентом" }] };
const calls = [];
window.ledgerTimeCalls = calls;
const entries = [];

const operations = {
  async calendar(input) {
    calls.push(["calendar", input]);
    return {
      from: "2026-11-01", through: "2026-11-30", readyToClose: false, totalSeconds: 0,
      entries: [
        { day: "2026-11-02", startedAt: "2026-11-02T08:00:00Z", seconds: 5400, origin: "ledger", state: "submitted",
          target: target("ABC-1"), localId: "done", remoteId: "r1", jira: null, needsReview: false },
        { day: "2026-11-03", startedAt: "2026-11-03T08:00:00Z", seconds: 1920, origin: "jira", state: "submitted",
          target: target("ABC-2"), localId: null, remoteId: "r2", jira: { instance: "fake", issueKey: "ABC-2" }, needsReview: false },
        { day: "2026-11-04", startedAt: "2026-11-04T08:00:00Z", seconds: 600, origin: "jira", state: "submitted",
          target: null, localId: null, remoteId: "r3", jira: { instance: "fake", issueKey: "ZZZ-9" }, needsReview: true,
          assignmentTargets: [target("ZZZ-9")] },
        ...entries,
      ],
    };
  },
  async meeting(input) {
    calls.push(["meeting", input]);
    const entry = { id: input.id, target: target(input.taskId), startedAt: "2026-11-03T09:00:00Z", seconds: input.minutes * 60,
      comment: "", source: "meeting", sourceId: input.meetingId ?? null, state: "draft", remoteId: null };
    items = items.map(row => row.subjects.includes(input.meetingId ?? input.eventKey)
      ? { ...row, state: "submitted", entry: { id: input.id, state: "draft" } } : row);
    return entry;
  },
  async submit(input) {
    calls.push(["submit", input]);
    items = items.map(row => row.entry?.id === input.id ? { ...row, entry: { ...row.entry, state: "submitted" } } : row);
    return { id: input.id, target: target("ABC-1"), startedAt: "2026-11-03T09:00:00Z", seconds: 1680, comment: "",
      source: "meeting", sourceId: null, state: "submitted", remoteId: "jira-1" };
  },
  async recover(input) { calls.push(["recover", input]); return { state: "submitted" }; },
  async manual(input) { calls.push(["manual", input]); return { ...input, state: "draft" }; },
  async timerStart(input) { calls.push(["timerStart", input]); return { ...input, state: "running", startedAt: "2026-11-03T09:00:00Z" }; },
  async timerStop(input) { calls.push(["timerStop", input]); return { state: "draft" }; },
  async assign(input) { calls.push(["assign", input]); return target(input.taskId); },
};

const meetingQueue = {
  async meetingQueue(input) {
    calls.push(["meetingQueue", input]);
    return { month: input.month, items, timeZone: "Europe/Moscow", problems: ["Календарь встреч не обновился: синтетическая причина"] };
  },
  async meetingBind(input) {
    calls.push(["meetingBind", input]);
    return {};
  },
  async meetingUnbind(input) { calls.push(["meetingUnbind", input]); return {}; },
  async meetingSkip(input) {
    if (window.ledgerFailSkip) throw new Error("Синтетический сбой пропуска");
    calls.push(["meetingSkip", input]);
    // Returning a meeting restores the state it had before it was skipped, as the server's queue does.
    items = items.map(row => row.subjects.includes(input.subject)
      ? input.skipped ? { ...row, state: "skipped", before: row.state } : { ...row, state: row.before ?? "ready" } : row);
    return {};
  },
  async meetingReinstate(input) {
    calls.push(["meetingReinstate", input]);
    items = items.map(row => row.subjects.includes(input.subject) ? { ...row, state: "needsReview" } : row);
    return {};
  },
  async meetingTasks({ projectId }) { calls.push(["meetingTasks", { projectId }]); return { tasks: tasksByProject[projectId] ?? [] }; },
  async meetingTaskAdd({ projectId, key, title }) {
    calls.push(["meetingTaskAdd", { projectId, key, title }]);
    tasksByProject[projectId] = [...(tasksByProject[projectId] ?? []).filter(task => task.key !== key), { key, title }]
      .sort((a, b) => a.key.localeCompare(b.key));
    return { tasks: tasksByProject[projectId] };
  },
  async meetingTaskRemove({ projectId, key }) {
    calls.push(["meetingTaskRemove", { projectId, key }]);
    tasksByProject[projectId] = (tasksByProject[projectId] ?? []).filter(task => task.key !== key);
    return { tasks: tasksByProject[projectId] };
  },
};

createRoot(document.getElementById("root")).render(<main className="ledger-theme">
  <WorkScreens screen={new URLSearchParams(location.search).get("screen") ?? "time"} registry={{
    records: registry, canEdit: true, canAccessSignedFiles: true,
    operations: { add: async () => ({}), closeRate: async () => ({}), file: async () => ({ contentBase64: "" }) },
  }} time={{
    operations, meetingQueue, canEdit: true, tasks: [{ id: "ABC-1", projectId: "project", label: "Синтетическая задача", jira: null }],
    meetings: [],
  }} />
</main>);
