// «Фискальный радар» R3: a missed window with the expected next one, and the verifier's word on the completeness of the
// conditions. Synthetic programmes only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOpportunityVerdict, opportunityPlace, screenOpportunities, urgentOpportunity } from "../../src/core/radar/opportunity-flow.ts";
import { currentPeriod, expectedWindowText, oneOffMissed, recheckDue, recheckList } from "../../src/core/radar/opportunity-window.ts";
import type { Opportunity, OpportunityProposal, SubmittedOpportunity } from "../../src/core/radar/opportunity.ts";
import { opportunityMatch } from "../../src/core/radar/match.ts";
import { radarDomains } from "../../src/core/radar/sources.ts";
import { dogc, scholarship } from "./opportunity-fixture.ts";

const next = { from: "2027-09-01", until: "2027-10-31", estimated: true };
const missedScholarship = () => scholarship({ window: { from: "2026-09-15", until: "2026-10-30" }, nextWindow: next });
const proposalOf = (over: Partial<OpportunityProposal> = {}): OpportunityProposal => ({
  id: "p1", runId: "run-1", previous: null, opportunityId: null, state: "proposed", fingerprints: ["dogc:dogc-900001"], programKey: "beca equitat sintetica",
  opportunity: missedScholarship(), verdict: null, reason: null, at: "2026-12-05T08:00:00.000Z", ...over,
});
const confirmed = { proposalId: "p1", verdict: "confirmed" as const, note: "", sources: [{ url: dogc("900001").url, opened: true, confirms: true, note: "" }],
  conditions: [0, 1, 2].map(index => ({ index, confirms: true, note: "" })) };
const stored = (over: Partial<Opportunity> = {}): Opportunity => ({
  ...applyOpportunityVerdict(proposalOf(), confirmed, radarDomains, "2026-12-05T09:00:00.000Z", "o1").opportunity!, ...over });

test("упущенное окно: правдоподобие следующего окна проверяет Ledger; разовая программа без следующего — принимается", () => {
  const closed = { from: "2026-09-15", until: "2026-10-30" };
  const item = (title: string, id: string, window: { from: string | null; until: string | null }, nextWindow: SubmittedOpportunity["nextWindow"]) =>
    scholarship({ title, program: title, sources: [dogc(id)], window, nextWindow });
  const screened = screenOpportunities([
    missedScholarship(),
    item("Разовая", "900002", { from: "2026-01-10", until: "2026-02-10" }, null),
    item("Старая", "900003", { from: "2024-11-01", until: "2024-12-04" }, { from: "2027-01-10", until: "2027-02-10", estimated: true }),
    item("Старая разовая", "900004", { from: "2024-11-01", until: "2024-12-04" }, null),
    item("Раньше закрытого", "900005", closed, { from: "2026-01-01", until: "2026-12-31", estimated: true }),
    item("Через 2099", "900006", closed, { from: "2099-09-01", until: "2099-10-31", estimated: true }),
    item("Конец раньше начала", "900007", closed, { from: "2027-10-31", until: "2027-09-01", estimated: true }),
    item("Через 24 месяца ровно", "900008", closed, { from: "2028-10-30", until: null, estimated: true }),
    item("На следующий день после 24 месяцев", "900009", closed, { from: "2028-10-31", until: null, estimated: true }),
    item("Без конца, давно началось", "900010", { from: "2026-03-01", until: "2026-04-01" }, { from: "2026-04-01", until: null, estimated: true }),
  ], [], [], radarDomains, "2026-12-05");
  assert.deepEqual(screened.accepted.map(row => [row.index, row.opportunity.title]), [[0, missedScholarship().title], [1, "Разовая"],
    [7, "Через 24 месяца ровно"]]);
  assert.deepEqual(screened.rejected.map(row => [row.index, row.reason]), [
    [2, "Окно подачи закрыто больше 24 месяцев назад."],
    [3, "Окно подачи закрыто больше 24 месяцев назад."],
    [4, "Ожидаемое следующее окно начинается раньше конца закрытого окна."],
    [5, "Ожидаемое следующее окно начинается позже чем через 24 месяца после закрытого."],
    [6, "Ожидаемое следующее окно: конец раньше начала."],
    [8, "Ожидаемое следующее окно начинается позже чем через 24 месяца после закрытого."],
    [9, "Окно подачи и ожидаемое следующее окно уже прошли."],
  ]);
});

test("следующее окно: «объявлено» ставит только проверяющий со ссылкой на объявление на разрешённом домене; иначе — оценка по прошлому году", () => {
  const announcedByAgent = proposalOf({ opportunity: { ...missedScholarship(), nextWindow: { ...next, estimated: false } } });
  assert.deepEqual(applyOpportunityVerdict(announcedByAgent, confirmed, radarDomains, "2026-12-05T09:00:00.000Z", "o1").opportunity!.nextWindow,
    { ...next, estimated: true });
  const announced = applyOpportunityVerdict(announcedByAgent, { ...confirmed, nextWindowAnnounced: { url: dogc("900099").url } }, radarDomains,
    "2026-12-05T09:00:00.000Z", "o1").opportunity!;
  assert.deepEqual([announced.nextWindow, announced.nextWindowSource], [{ ...next, estimated: false }, dogc("900099").url]);
  const elsewhere = applyOpportunityVerdict(announcedByAgent, { ...confirmed, nextWindowAnnounced: { url: "https://blog.example.com/beca" } }, radarDomains,
    "2026-12-05T09:00:00.000Z", "o1").opportunity!;
  assert.deepEqual([elsewhere.nextWindow, elsewhere.nextWindowSource], [{ ...next, estimated: true }, null]);
});

test("разовая упущенная, перепроверка без конца окна — 90 дней, отложенная не уходит агенту, период подачи при перепроверке", () => {
  const oneOff = stored({ window: { from: "2026-01-10", until: "2026-02-10" }, nextWindow: null });
  assert.deepEqual([oneOffMissed(oneOff), oneOffMissed(stored()), oneOffMissed(stored({ nextWindow: null, window: { from: "2026-12-01", until: "2026-12-30" } }))],
    [true, false, false]);
  const open = stored({ nextWindow: { from: "2027-09-01", until: null, estimated: true } });
  assert.deepEqual(["2027-08-02", "2027-11-30", "2027-12-01"].map(day => opportunityPlace(open, day)), ["queue", "queue", "missed"]);
  const row = stored();
  assert.deepEqual(recheckList([row], "2027-08-16").map(item => item.id), ["o1"]);
  assert.deepEqual(recheckList([{ ...row, state: "snoozed", snoozedUntil: "2027-08-20" }], "2027-08-16"), []);
  assert.deepEqual(recheckList([{ ...row, state: "snoozed", snoozedUntil: "2027-08-16" }], "2027-08-16").map(item => item.id), ["o1"]);
  assert.deepEqual(recheckList([row, { ...row, id: "o2", previous: "o1", period: "2027/2028",
    window: { from: "2027-09-01", until: "2027-10-31" }, nextWindow: null }], "2027-08-16").map(item => item.id), []);
  assert.deepEqual([currentPeriod(row, "2026-10-20"), currentPeriod(row, "2027-09-10"), currentPeriod({ ...row, period: "2026" }, "2027-09-10")],
    ["2026/2027", "2027/2028", "2027"]);
});

test("упущенное окно 15.09–30.10.2026, следующее «сентябрь–октябрь 2027 (по прошлому году)»: сейчас — упущенные; 16.08.2027 — очередь с пометкой; push один", () => {
  const settings = { urgentDays: 21, openingDays: 7 };
  const row = stored();
  assert.equal(expectedWindowText(row.nextWindow!), "сентябрь–октябрь 2027 (по прошлому году)");
  assert.equal(opportunityPlace(row, "2026-12-05"), "missed");
  assert.equal(recheckDue(row, "2026-12-05"), false);
  assert.equal(urgentOpportunity(row, "met", "2026-12-05", settings), null);
  // 30 days before 01.09.2027 — 02.08.2027.
  assert.equal(opportunityPlace(row, "2027-08-01"), "missed");
  assert.equal(opportunityPlace(row, "2027-08-02"), "queue");
  assert.equal(opportunityPlace(row, "2027-08-16"), "queue");
  assert.equal(recheckDue(row, "2027-08-16"), true);
  assert.equal(urgentOpportunity(row, "met", "2027-08-16", settings), null);
  assert.equal(urgentOpportunity(row, "met", "2027-08-25", settings), "opens");
  const pushed = { ...row, pushed: { from: "2027-09-01", until: "2027-10-31" } };
  assert.equal(urgentOpportunity(pushed, "met", "2027-08-26", settings), null);
  // A newer opportunity of the programme already found: the old one stays missed and never pushes.
  assert.equal(opportunityPlace(row, "2027-08-16", true), "missed");
  assert.equal(urgentOpportunity(row, "met", "2027-08-25", settings, true), null);
  // The expected window over: missed again.
  assert.equal(opportunityPlace(row, "2027-11-01"), "missed");
  assert.equal(opportunityPlace({ ...row, state: "dismissed" }, "2027-08-16"), "decided");
});

test("ожидаемое окно словами: объявленные даты, один месяц, через год, без конца", () => {
  assert.equal(expectedWindowText({ from: "2027-09-15", until: "2027-10-30", estimated: false }), "с 15.09.2027 по 30.10.2027");
  assert.equal(expectedWindowText({ from: "2027-03-01", until: "2027-03-31", estimated: true }), "март 2027 (по прошлому году)");
  assert.equal(expectedWindowText({ from: "2027-12-01", until: "2028-01-31", estimated: true }), "декабрь 2027 – январь 2028 (по прошлому году)");
  assert.equal(expectedWindowText({ from: "2027-09-01", until: null, estimated: true }), "с сентября 2027 (по прошлому году)");
  assert.equal(expectedWindowText({ from: "2027-09-15", until: null, estimated: false }), "с 15.09.2027");
});

test("условия перечислены не полностью: находка принимается с пометкой, общий итог не может быть «подходит»", () => {
  const outcome = applyOpportunityVerdict(proposalOf(), { ...confirmed, conditionsComplete: false,
    missingConditions: ["Залог по договору аренды внесён в INCASÒL", "Не получает другую помощь на ту же цель"] }, radarDomains,
  "2026-12-05T09:00:00.000Z", "o1");
  assert.equal(outcome.proposal.state, "verified");
  assert.deepEqual(outcome.opportunity!.missingConditions, ["Залог по договору аренды внесён в INCASÒL", "Не получает другую помощь на ту же цель"]);
  const met = [{ status: "met" as const, missing: null }];
  assert.equal(opportunityMatch(outcome.opportunity!, met), "unknown");
  assert.equal(opportunityMatch(outcome.opportunity!, [{ status: "unmet", missing: null }]), "unmet");
  // Complete, or not said (older verdicts): the match as before.
  assert.equal(opportunityMatch(stored(), met), "met");
  const complete = applyOpportunityVerdict(proposalOf(), { ...confirmed, conditionsComplete: true }, radarDomains, "2026-12-05T09:00:00.000Z", "o1");
  assert.deepEqual([complete.opportunity!.missingConditions, opportunityMatch(complete.opportunity!, met)], [[], "met"]);
  // False without naming them: still marked.
  const unnamed = applyOpportunityVerdict(proposalOf(), { ...confirmed, conditionsComplete: false }, radarDomains, "2026-12-05T09:00:00.000Z", "o1");
  assert.deepEqual(unnamed.opportunity!.missingConditions, ["проверяющий не назвал, какие"]);
});
