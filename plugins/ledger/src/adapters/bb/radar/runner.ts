// A run of the weekly watch: a request with its lifetime, a researcher's thread, the proposals it submits, a verifier's
// thread on the batch, the verdicts applied to the owner's findings. One watch at a time (the mechanics are shared with
// the search of opportunities in `run-core.ts`). Nothing here writes into rules or calculations.
import { readFindingsArguments, readVerdictsArguments } from "../../../core/radar/arguments.ts";
import { radarLimits, type RadarRun } from "../../../core/radar/contract.ts";
import type { CatalogEntry } from "../../../core/radar/catalog.ts";
import { screenFindings } from "../../../core/radar/intake.ts";
import type { Finding, Proposal } from "../../../core/radar/model.ts";
import { daysUntil, madridDay, urgentPush, watchDue } from "../../../core/radar/schedule.ts";
import { radarDomains } from "../../../core/radar/sources.ts";
import { applyVerdict } from "../../../core/radar/verify.ts";
import { registryTransaction } from "../registry/migration.ts";
import { researcherTask, verifierTask } from "./prompts.ts";
import { createRunCore, refusedArguments, requestIdOf, unavailableRequest, type RunCoreDeps, type ToolAnswer, type ToolContext } from "./run-core.ts";

export { RadarError, spawnTimeoutMs, unavailableRequest, type SpawnRequest, type ToolAnswer } from "./run-core.ts";

export type RunnerDeps = RunCoreDeps & {
  push(message: { title: string; body: string }): Promise<void>;
  /** The rule catalog with the threshold versions the calculations apply now. */
  catalog(): CatalogEntry[];
  newId(): string;
};
const note = (text: string) => text.slice(0, 500);
const accessWas = { researcher: "Доступ был: сдайте находки или пустую пачку с final: true.", verifier: "Доступ был: сдайте вердикты с final: true." };

export function createRadarRunner(deps: RunnerDeps) {
  const { store } = deps;
  const core = createRunCore(deps, "watch", {
    researcher: { title: "Ledger · радар: изменения законов", role: "researcher" },
    verifier: { title: "Ledger · радар: проверка находок", role: "verifier" },
  }, "находки");
  const { iso, finish, refuse, accepted, refusedBefore, own } = core;

  const domains = () => [...radarDomains, ...store.settings().domains];

  async function start(trigger: RadarRun["trigger"]): Promise<RadarRun> {
    return core.begin(trigger, requestId => researcherTask({ requestId, today: madridDay(deps.now()), catalog: deps.catalog(), domains: domains(),
      known: store.findings() }));
  }

  async function verify(run: RadarRun): Promise<RadarRun> {
    const waiting = store.proposals(run.id).filter(row => row.state === "proposed");
    if (!waiting.length) return finish(run, "done");
    return core.toVerifier(run, requestId => verifierTask({ requestId, today: madridDay(deps.now()), domains: domains(), proposals: waiting }));
  }

  async function submitFindings(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const read = readFindingsArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "researcher", context);
    if (!found) return { ok: false, text: read.ok ? unavailableRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "researcher", read.error, refusedArguments(read.error));
    const report = read.value;
    if (report.kind === "no_source_access") {
      // A probe after refused batches, or after findings were taken, is not «no access»: the run stays open.
      if (refusedBefore(found, "researcher") || found.counts.proposed || found.counts.rejected || found.counts.duplicates) {
        return refuse(found, "researcher", `no_source_access после отклонённой попытки: ${accessWas.researcher}`, accessWas.researcher);
      }
      finish(found, "no_source_access", ["Нет доступа к источникам: агент не может открыть веб.", `Агент: ${report.note}`]);
      return { ok: true, text: "Принято: нет доступа к источникам." };
    }
    const run = accepted(found, "researcher");
    const result = registryTransaction(deps.db, () => {
      const waiting = store.proposals(run.id);
      const room = Math.max(0, radarLimits.perRun - waiting.length);
      const screened = screenFindings(report.findings, store.findings(), waiting.filter(row => row.state === "proposed")
        .map(row => ({ findingId: row.findingId, fingerprints: row.fingerprints, legal: row.finding.legal })), domains());
      const kept = screened.accepted.slice(0, room);
      const over = screened.accepted.slice(room).map(row => ({ index: row.index, title: row.finding.title, reason: "Предел находок прогона." }));
      const rejected = [...screened.rejected, ...over];
      for (const row of kept) {
        const proposal: Proposal = { id: deps.newId(), runId: run.id, findingId: row.findingId, relation: row.relation, state: "proposed",
          fingerprints: row.fingerprints,
          finding: row.finding, verdict: null, reason: null, at: iso() };
        store.putProposal(proposal);
      }
      const updated: RadarRun = { ...run, counts: { ...run.counts, proposed: run.counts.proposed + kept.length,
        rejected: run.counts.rejected + rejected.length, duplicates: run.counts.duplicates + screened.duplicates.length,
        droppedSources: run.counts.droppedSources + screened.droppedSources },
      rejections: [...run.rejections, ...rejected.map(row => ({ title: row.title, reason: row.reason }))].slice(-100) };
      store.putRun(updated);
      store.record("radar", "radar.findings", { run: run.id, kept: kept.length, rejected: rejected.length, duplicates: screened.duplicates.length });
      return { updated, kept: kept.length, rejected, duplicates: screened.duplicates.length };
    });
    if (report.final) await verify(result.updated);
    const refused = result.rejected.map(row => `№${row.index + 1} «${row.title}»: ${row.reason}`).join("; ");
    return { ok: true, text: `Принято ${result.kept}, дублей ${result.duplicates}, отклонено ${result.rejected.length}${refused ? ` (${refused})` : ""}.` };
  }

  /** One push per finding and day of effect; again only when the day moves or the norm comes into force. */
  async function pushUrgent(run: RadarRun, findings: readonly Finding[]) {
    const settings = store.settings();
    const today = madridDay(deps.now());
    let pushed = 0;
    const notes: string[] = [];
    const due = (row: Finding) => urgentPush(row, today, settings.urgentDays) && (!row.pushed || row.pushed.from !== row.effect.from
      || (!row.pushed.inForce && row.legal.status === "in_force"));
    for (const finding of findings.filter(due)) {
      const days = daysUntil(today, finding.effect.from);
      try {
        await deps.push({ title: `Радар: закон вступает в силу ${days === 0 ? "сегодня" : `через ${days} дн.`}`, body: finding.title });
        const latest = store.finding(finding.id);
        if (latest) store.putFinding({ ...latest, pushed: { from: finding.effect.from, inForce: finding.legal.status === "in_force" } });
        pushed += 1;
      } catch {
        notes.push(`Срочное уведомление не отправлено: «${finding.title}».`);
      }
    }
    if (!pushed && !notes.length) return;
    const latest = store.run(run.id) ?? run;
    store.putRun({ ...latest, counts: { ...latest.counts, pushed: latest.counts.pushed + pushed }, notes: [...latest.notes, ...notes.map(note)].slice(-20) });
  }

  async function submitVerdicts(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const read = readVerdictsArguments(input);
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
        for (const row of store.proposals(found.id).filter(item => item.state === "proposed")) {
          store.putProposal({ ...row, state: "unverified", reason: "Проверяющий без доступа к источникам." });
        }
        finish(found, "no_source_access", ["Нет доступа к источникам у проверяющего: находки не проверены и владельцу не показаны.", `Агент: ${report.note}`]);
      });
      return { ok: true, text: "Принято: нет доступа к источникам." };
    }
    const run = accepted(found, "verifier");
    const result = registryTransaction(deps.db, () => {
      const proposals = new Map(store.proposals(run.id).map(row => [row.id, row]));
      const verified: Finding[] = [];
      const ignored: string[] = [];
      let confirmed = 0;
      let rejected = 0;
      for (const ruling of report.verdicts) {
        const proposal = proposals.get(ruling.proposalId);
        if (!proposal || proposal.state !== "proposed") {
          ignored.push(ruling.proposalId);
          continue;
        }
        const current = proposal.findingId ? store.finding(proposal.findingId) : null;
        const outcome = applyVerdict(current, proposal, ruling, domains(), iso(), deps.newId());
        store.putProposal(outcome.proposal);
        proposals.set(proposal.id, outcome.proposal);
        if (outcome.finding) {
          store.putFinding(outcome.finding);
          verified.push(outcome.finding);
          confirmed += 1;
        } else rejected += 1;
      }
      let next: RadarRun = { ...run, counts: { ...run.counts, verified: run.counts.verified + confirmed } };
      store.putRun(next);
      store.record("radar", "radar.verdicts", { run: run.id, confirmed, rejected, ignored: ignored.length });
      const open = [...proposals.values()].filter(row => row.state === "proposed");
      if (report.final || !open.length) {
        for (const row of open) store.putProposal({ ...row, state: "unverified", reason: "Проверяющий не вынес вердикт." });
        next = finish(next, "done");
      }
      return { next, verified, confirmed, rejected, ignored };
    });
    await pushUrgent(result.next, result.verified);
    return { ok: true, text: `Подтверждено ${result.confirmed}, отклонено ${result.rejected}${result.ignored.length ? `, не из этой пачки ${result.ignored.length}` : ""}.` };
  }

  /** A thread of an open request stopped: the researcher without a final batch goes on to verification (or ends with no
   * result), the verifier ends the run; a failed thread fails it. */
  async function threadSettled(threadId: string, outcome: "idle" | "failed", error: string | null) {
    const run = core.ofThread(threadId);
    if (!run) return;
    if (outcome === "failed") {
      finish(run, "failed", [`Тред ${run.status === "verifying" ? "проверяющего" : "исследователя"} остановился с ошибкой${error ? `: ${error.slice(0, 200)}` : ""}.`]);
      return;
    }
    if (run.status === "researching") {
      if (store.proposals(run.id).length) await verify(run);
      else finish(run, "no_result", ["Исследователь завершил работу, не сдав находок."]);
      return;
    }
    registryTransaction(deps.db, () => {
      for (const row of store.proposals(run.id).filter(item => item.state === "proposed")) {
        store.putProposal({ ...row, state: "unverified", reason: "Проверяющий не вынес вердикт." });
      }
      finish(run, "done");
    });
  }

  async function tick() {
    if (!watchDue(store.settings(), deps.now(), core.lastScheduledAt())) return;
    await core.scheduled(() => start("schedule"));
  }

  return { start, submitFindings, submitVerdicts, threadSettled, tick, shown: core.shown, active: () => core.active() !== null };
}

export type RadarRunner = ReturnType<typeof createRadarRunner>;
