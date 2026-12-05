// A run of the weekly search of opportunities: the researcher gets only the anonymized profile, the allowed sources,
// the known opportunities and the owner's declines; its proposals go to an independent verifier who confirms the norm
// and every condition at the first source; confirmed ones reach the owner's queue. Urgent windows are pushed once per
// opportunity and window, after the verdicts and at every hourly tick. Nothing is filed or applied.
import { radarLimits, type RadarRun } from "../../../core/radar/contract.ts";
import { matchConditions, opportunityMatch } from "../../../core/radar/match.ts";
import { readOpportunitiesArguments, readOpportunityVerdictsArguments } from "../../../core/radar/opportunity-arguments.ts";
import { applyOpportunityVerdict, screenOpportunities, urgentOpportunity, type KnownOpportunity } from "../../../core/radar/opportunity-flow.ts";
import { currentWindow, estimatedText, recheckDue, recheckText, superseding } from "../../../core/radar/opportunity-window.ts";
import { declineLabels, declineScopeLabels, type Opportunity, type OpportunityProposal } from "../../../core/radar/opportunity.ts";
import type { AgentProfile, MatchFacts } from "../../../core/radar/profile.ts";
import { daysUntil, madridDay, opportunityDue } from "../../../core/radar/schedule.ts";
import { radarDomains } from "../../../core/radar/sources.ts";
import { registryTransaction } from "../registry/migration.ts";
import { opportunityResearcherTask, opportunityVerifierTask } from "./opportunity-prompts.ts";
import type { OpportunityStore } from "./opportunity-store.ts";
import { createRunCore, refusedArguments, requestIdOf, unavailableRequest, type RunCoreDeps, type ToolAnswer, type ToolContext } from "./run-core.ts";

export type OpportunityRunnerDeps = RunCoreDeps & {
  opportunities: OpportunityStore;
  /** The anonymized profile of today. */
  profile(): Promise<AgentProfile>;
  /** The profile and the owner's own facts the conditions are matched with. */
  matching(): Promise<{ profile: AgentProfile; facts: MatchFacts }>;
  push(message: { title: string; body: string }): Promise<void>;
  newId(): string;
};
const note = (text: string) => text.slice(0, 500);
/** The request id the owner's preview of the task shows; a real run puts its own in its place. */
export const previewRequestId = "00000000-0000-4000-8000-000000000000";
const accessWas = { researcher: "Доступ был: сдайте возможности или пустую пачку с final: true.", verifier: "Доступ был: сдайте вердикты с final: true." };
const known = (rows: readonly Opportunity[]): KnownOpportunity[] => rows.map(row => ({ id: row.id, programKey: row.programKey, period: row.period,
  fingerprints: row.fingerprints, declinedForever: row.state === "dismissed" && row.dismissal?.scope === "forever" }));
const waiting = (rows: readonly OpportunityProposal[]): KnownOpportunity[] => rows.filter(row => row.state === "proposed")
  .map(row => ({ id: row.id, programKey: row.programKey, period: row.opportunity.period, fingerprints: row.fingerprints }));

export function createOpportunityRunner(deps: OpportunityRunnerDeps) {
  const { store, opportunities } = deps;
  const core = createRunCore(deps, "opportunity", { researcher: { role: "opportunity_researcher" }, verifier: { role: "opportunity_verifier" } },
    "возможности", "возможности");
  const { iso, finish, refuse, accepted, refusedBefore, own } = core;
  const domains = () => [...radarDomains, ...store.settings().domains];
  const today = () => madridDay(deps.now());

  /** The researcher's whole task for a request: nothing about the owner but the profile, the known programmes and the
   * labels of the declines. */
  async function taskFor(requestId: string, profile: AgentProfile) {
    const all = opportunities.opportunities();
    const declined = all.filter(row => row.state === "dismissed" && row.dismissal)
      .map(row => ({ program: row.program, period: row.period, reason: declineLabels[row.dismissal!.reason], scope: declineScopeLabels[row.dismissal!.scope] }));
    // Missed windows whose expected next window opens soon: the search rechecks their conditions (R3).
    const day = today();
    const recheck = all.filter(row => row.state !== "dismissed" && row.state !== "filed" && !superseding(row, all) && recheckDue(row, day))
      .map(row => ({ program: row.program, period: row.period, fingerprints: row.fingerprints, nextWindow: row.nextWindow! }));
    return opportunityResearcherTask({ requestId, today: day, profile, domains: domains(),
      known: all.map(row => ({ program: row.program, period: row.period, fingerprints: row.fingerprints })), declined, recheck });
  }

  async function start(trigger: RadarRun["trigger"]): Promise<RadarRun> {
    // The profile is read before the run exists: a run never starts on half a task.
    const profile = await deps.profile();
    const task = await taskFor(previewRequestId, profile);
    return core.begin(trigger, requestId => task.replaceAll(previewRequestId, requestId));
  }

  async function verify(run: RadarRun): Promise<RadarRun> {
    const batch = opportunities.proposals(run.id).filter(row => row.state === "proposed");
    if (!batch.length) return finish(run, "done");
    return core.toVerifier(run, requestId => opportunityVerifierTask({ requestId, today: today(), domains: domains(), proposals: batch }));
  }

  async function submitOpportunities(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const read = readOpportunitiesArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "researcher", context);
    if (!found) return { ok: false, text: read.ok ? unavailableRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "researcher", read.error, refusedArguments(read.error));
    const report = read.value;
    if (report.kind === "no_source_access") {
      if (refusedBefore(found, "researcher") || found.counts.proposed || found.counts.rejected || found.counts.duplicates) {
        return refuse(found, "researcher", `no_source_access после отклонённой попытки: ${accessWas.researcher}`, accessWas.researcher);
      }
      finish(found, "no_source_access", ["Нет доступа к источникам: агент не может открыть веб.", `Агент: ${report.note}`]);
      return { ok: true, text: "Принято: нет доступа к источникам." };
    }
    const run = accepted(found, "researcher");
    const result = registryTransaction(deps.db, () => {
      const proposals = opportunities.proposals(run.id);
      const room = Math.max(0, radarLimits.perRun - proposals.length);
      const screened = screenOpportunities(report.opportunities, known(opportunities.opportunities()), waiting(proposals), domains(), today());
      const kept = screened.accepted.slice(0, room);
      const over = screened.accepted.slice(room).map(row => ({ index: row.index, title: row.opportunity.title, reason: "Предел находок прогона." }));
      const rejected = [...screened.rejected, ...over];
      for (const row of kept) {
        opportunities.putProposal({ id: deps.newId(), runId: run.id, previous: row.previous, opportunityId: null, state: "proposed", fingerprints: row.fingerprints,
          programKey: row.programKey, opportunity: row.opportunity, verdict: null, reason: null, at: iso() });
      }
      const updated: RadarRun = { ...run, counts: { ...run.counts, proposed: run.counts.proposed + kept.length,
        rejected: run.counts.rejected + rejected.length, duplicates: run.counts.duplicates + screened.duplicates.length,
        droppedSources: run.counts.droppedSources + screened.droppedSources },
      rejections: [...run.rejections, ...rejected.map(row => ({ title: row.title, reason: row.reason }))].slice(-100) };
      store.putRun(updated);
      store.record("radar", "radar.opportunities", { run: run.id, kept: kept.length, rejected: rejected.length, duplicates: screened.duplicates.length });
      return { updated, kept: kept.length, rejected, duplicates: screened.duplicates.length };
    });
    if (report.final) await verify(result.updated);
    const refused = result.rejected.map(row => `№${row.index + 1} «${row.title}»: ${row.reason}`).join("; ");
    return { ok: true, text: `Принято ${result.kept}, дублей ${result.duplicates}, отклонено ${result.rejected.length}${refused ? ` (${refused})` : ""}.` };
  }

  /** Pushes the urgent windows not pushed yet; a failed push is written to the run (or the radar's journal) and breaks
   * nothing. */
  async function pushUrgent(runId: string | null) {
    const settings = store.settings();
    const day = today();
    const rows = opportunities.opportunities();
    if (!rows.length) return;
    const { profile, facts } = await deps.matching();
    let pushed = 0;
    const notes: string[] = [];
    for (const row of rows) {
      const superseded = superseding(row, rows);
      const when = urgentOpportunity(row, opportunityMatch(row, matchConditions(row.conditions, profile, facts)), day,
        { urgentDays: settings.opportunityUrgentDays, openingDays: settings.opportunityOpeningDays }, superseded);
      if (!when) continue;
      // The expected next window of a missed one while it is due (R3), else its own.
      const { estimated, ...window } = currentWindow(row, day);
      const recheck = recheckDue(row, day);
      const days = daysUntil(day, when === "opens" ? window.from! : window.until!);
      const timing = days === 0 ? "сегодня" : `через ${days} дн.`;
      try {
        await deps.push({ title: `Радар: окно подачи ${when === "opens" ? "открывается" : "закрывается"} ${timing}${estimated ? ` (${estimatedText})` : ""}`,
          body: recheck ? `${row.title} — ${recheckText}` : row.title });
        const latest = opportunities.opportunity(row.id);
        if (latest) opportunities.putOpportunity({ ...latest, pushed: window });
        pushed += 1;
      } catch {
        notes.push(`Срочное уведомление не отправлено: «${row.title}».`);
      }
    }
    if (!pushed && !notes.length) return;
    const run = runId ? store.run(runId) : null;
    if (run) store.putRun({ ...run, counts: { ...run.counts, pushed: run.counts.pushed + pushed }, notes: [...run.notes, ...notes.map(note)].slice(-20) });
    else store.record("radar", "radar.opportunityPush", { pushed, failed: notes.length });
  }

  async function submitVerdicts(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const read = readOpportunityVerdictsArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "verifier", context);
    if (!found) return { ok: false, text: read.ok ? unavailableRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "verifier", read.error, refusedArguments(read.error));
    const report = read.value;
    if (report.kind === "no_source_access") {
      if (refusedBefore(found, "verifier") || found.counts.verified) {
        return refuse(found, "verifier", `no_source_access после отклонённой попытки: ${accessWas.verifier}`, accessWas.verifier);
      }
      registryTransaction(deps.db, () => {
        for (const row of opportunities.proposals(found.id).filter(item => item.state === "proposed")) {
          opportunities.putProposal({ ...row, state: "unverified", reason: "Проверяющий без доступа к источникам." });
        }
        finish(found, "no_source_access", ["Нет доступа к источникам у проверяющего: возможности не проверены и владельцу не показаны.", `Агент: ${report.note}`]);
      });
      return { ok: true, text: "Принято: нет доступа к источникам." };
    }
    const run = accepted(found, "verifier");
    const result = registryTransaction(deps.db, () => {
      const proposals = new Map(opportunities.proposals(run.id).map(row => [row.id, row]));
      const ignored: string[] = [];
      let confirmed = 0;
      let rejected = 0;
      for (const ruling of report.verdicts) {
        const proposal = proposals.get(ruling.proposalId);
        if (!proposal || proposal.state !== "proposed") {
          ignored.push(ruling.proposalId);
          continue;
        }
        const outcome = applyOpportunityVerdict(proposal, ruling, domains(), iso(), deps.newId());
        opportunities.putProposal(outcome.proposal);
        proposals.set(proposal.id, outcome.proposal);
        if (outcome.opportunity) {
          opportunities.putOpportunity(outcome.opportunity);
          confirmed += 1;
        } else rejected += 1;
      }
      let next: RadarRun = { ...run, counts: { ...run.counts, verified: run.counts.verified + confirmed } };
      store.putRun(next);
      store.record("radar", "radar.opportunityVerdicts", { run: run.id, confirmed, rejected, ignored: ignored.length });
      const open = [...proposals.values()].filter(row => row.state === "proposed");
      if (report.final || !open.length) {
        for (const row of open) opportunities.putProposal({ ...row, state: "unverified", reason: "Проверяющий не вынес вердикт." });
        next = finish(next, "done");
      }
      return { next, confirmed, rejected, ignored };
    });
    if (result.confirmed) await pushUrgent(result.next.id);
    return { ok: true, text: `Подтверждено ${result.confirmed}, отклонено ${result.rejected}${result.ignored.length ? `, не из этой пачки ${result.ignored.length}` : ""}.` };
  }

  async function threadSettled(threadId: string, outcome: "idle" | "failed", error: string | null) {
    const run = core.ofThread(threadId);
    if (!run) return;
    if (outcome === "failed") {
      finish(run, "failed", [`Тред ${run.status === "verifying" ? "проверяющего" : "исследователя"} остановился с ошибкой${error ? `: ${error.slice(0, 200)}` : ""}.`]);
      return;
    }
    if (run.status === "researching") {
      if (opportunities.proposals(run.id).length) await verify(run);
      else finish(run, "no_result", ["Исследователь завершил работу, не сдав возможностей."]);
      return;
    }
    registryTransaction(deps.db, () => {
      for (const row of opportunities.proposals(run.id).filter(item => item.state === "proposed")) {
        opportunities.putProposal({ ...row, state: "unverified", reason: "Проверяющий не вынес вердикт." });
      }
      finish(run, "done");
    });
  }

  /** Every hour: the urgent windows, and the weekly run when its day and hour come. */
  async function tick() {
    await pushUrgent(null);
    const settings = store.settings();
    if (!opportunityDue(settings, deps.now(), core.lastScheduledAt())) return;
    await core.scheduled(() => start("schedule"));
  }

  return { start, previewTask: async () => taskFor(previewRequestId, await deps.profile()), submitOpportunities, submitVerdicts, threadSettled, tick, pushUrgent, shown: core.shown, active: () => core.active() !== null };
}

export type OpportunityRunner = ReturnType<typeof createOpportunityRunner>;
