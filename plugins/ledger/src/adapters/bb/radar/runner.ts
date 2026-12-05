// A run of the weekly watch: a request with its lifetime, a researcher's thread, the proposals it submits, a verifier's
// thread on the batch, the verdicts applied to the owner's findings. One run at a time; an expired run reads as
// expired and is written so only by the next start. Nothing here writes into rules or calculations.
import { radarLimits, type AgentRequest, type RadarRun } from "../../../core/radar/contract.ts";
import { ruleCatalog } from "../../../core/radar/catalog.ts";
import { screenFindings } from "../../../core/radar/intake.ts";
import type { Finding, Proposal, SubmittedFinding, Verdict } from "../../../core/radar/model.ts";
import { daysUntil, madridDay, urgentPush, watchDue } from "../../../core/radar/schedule.ts";
import { radarDomains } from "../../../core/radar/sources.ts";
import { applyVerdict } from "../../../core/radar/verify.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { researcherTask, verifierTask } from "./prompts.ts";
import type { RadarStore } from "./store.ts";

export class RadarError extends Error {
  readonly code: "invalid" | "conflict" | "not_found" | "forbidden";
  constructor(code: RadarError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type SpawnRequest = { projectId: string; providerId: string; model: string; title: string; prompt: string;
  role: "researcher" | "verifier"; requestId: string };
export type RunnerDeps = {
  db: ImportDatabase; store: RadarStore;
  spawn(request: SpawnRequest): Promise<{ threadId: string }>;
  push(message: { title: string; body: string }): Promise<void>;
  now(): Date; newId(): string;
};
type ToolContext = { threadId: string; projectId: string };
export type ToolAnswer = { ok: boolean; text: string };

export const unavailableRequest = "Запрос радара недоступен для этого треда или истёк.";
const activeStatuses = new Set<RadarRun["status"]>(["researching", "verifying"]);
const note = (text: string) => text.slice(0, 500);
const requestOf = (run: RadarRun) => run.status === "verifying" ? run.verifier : run.researcher;

export function createRadarRunner(deps: RunnerDeps) {
  const { store } = deps;
  let starting = false;
  const iso = () => deps.now().toISOString();

  const isActive = (run: RadarRun, at = iso()) => activeStatuses.has(run.status) && (requestOf(run)?.expiresAt ?? "") > at;
  /** As the owner reads it: an active run past its request's lifetime is expired. Writes nothing. */
  const shown = (run: RadarRun): RadarRun => activeStatuses.has(run.status) && !isActive(run) ? { ...run, status: "expired" } : run;
  const active = () => store.runs(10).find(run => isActive(run)) ?? null;

  function request(model: string, projectId: string): AgentRequest {
    const ttl = store.settings().requestTtlMinutes * 60_000;
    return { requestId: crypto.randomUUID(), projectId, threadId: null, model, expiresAt: new Date(deps.now().getTime() + ttl).toISOString(), closed: false };
  }

  function finish(run: RadarRun, status: RadarRun["status"], extra: string[] = []): RadarRun {
    const done = { ...run, status, finishedAt: iso(), notes: [...run.notes, ...extra.map(note)].slice(-20),
      researcher: { ...run.researcher, closed: true }, verifier: run.verifier && { ...run.verifier, closed: true } };
    store.putRun(done);
    store.record("radar", "radar.finish", { run: run.id, status });
    return done;
  }

  async function spawnFor(run: RadarRun, role: "researcher" | "verifier", prompt: string): Promise<RadarRun> {
    const settings = store.settings();
    const own = role === "researcher" ? run.researcher : run.verifier!;
    try {
      const { threadId } = await deps.spawn({ projectId: own.projectId, providerId: settings.providerId, model: own.model, prompt, role,
        requestId: own.requestId, title: role === "researcher" ? "Ledger · радар: изменения законов" : "Ledger · радар: проверка находок" });
      const latest = store.run(run.id) ?? run;
      const bound = role === "researcher" ? { ...latest, researcher: { ...latest.researcher, threadId } }
        : { ...latest, verifier: { ...latest.verifier!, threadId } };
      store.putRun(bound);
      return bound;
    } catch {
      return finish(store.run(run.id) ?? run, "failed", [role === "researcher" ? "BB не открыл тред исследователя." : "BB не открыл тред проверяющего."]);
    }
  }

  async function start(trigger: RadarRun["trigger"]): Promise<RadarRun> {
    if (starting || active()) throw new RadarError("conflict", "Прогон радара уже идёт: дождитесь его завершения.");
    const settings = store.settings();
    if (!settings.projectId) throw new RadarError("invalid", "Выберите проект BB для тредов радара в настройках.");
    starting = true;
    try {
      const run = registryTransaction(deps.db, () => {
        if (active()) throw new RadarError("conflict", "Прогон радара уже идёт: дождитесь его завершения.");
        for (const stale of store.runs(10).filter(row => activeStatuses.has(row.status))) finish(stale, "expired", ["Срок запроса истёк."]);
        const created: RadarRun = { id: crypto.randomUUID(), trigger, startedAt: iso(), finishedAt: null, status: "researching",
          researcher: request(settings.researcherModel, settings.projectId!), verifier: null,
          counts: { proposed: 0, verified: 0, rejected: 0, duplicates: 0, droppedSources: 0, pushed: 0 }, rejections: [], notes: [] };
        store.putRun(created);
        store.record("radar", "radar.start", { run: created.id, trigger });
        return created;
      });
      return await spawnFor(run, "researcher", researcherTask({ requestId: run.researcher.requestId, today: madridDay(deps.now()),
        catalog: ruleCatalog(), domains: radarDomains, known: store.findings() }));
    } finally {
      starting = false;
    }
  }

  /** The run whose open request of this role carries the id, called from its own thread and project. */
  function own(requestId: string, role: "researcher" | "verifier", context: ToolContext) {
    const run = store.runs(10).find(row => (role === "researcher" ? row.researcher : row.verifier)?.requestId === requestId);
    const mine = run && (role === "researcher" ? run.researcher : run.verifier);
    const status = role === "researcher" ? "researching" : "verifying";
    if (!run || !mine || run.status !== status || !isActive(run) || mine.closed || mine.threadId !== context.threadId
      || mine.projectId !== context.projectId) return null;
    return run;
  }

  async function verify(run: RadarRun): Promise<RadarRun> {
    const waiting = store.proposals(run.id).filter(row => row.state === "proposed");
    if (!waiting.length) return finish(run, "done");
    const settings = store.settings();
    const next: RadarRun = { ...run, status: "verifying", researcher: { ...run.researcher, closed: true },
      verifier: request(settings.verifierModel, run.researcher.projectId) };
    store.putRun(next);
    return spawnFor(next, "verifier", verifierTask({ requestId: next.verifier!.requestId, today: madridDay(deps.now()), domains: radarDomains,
      proposals: waiting }));
  }

  async function submitFindings(context: ToolContext, report: { requestId: string } & ({ findings: SubmittedFinding[]; final: boolean }
    | { outcome: "no_source_access"; note: string })): Promise<ToolAnswer> {
    const run = own(report.requestId, "researcher", context);
    if (!run) return { ok: false, text: unavailableRequest };
    if ("outcome" in report) {
      finish(run, "no_source_access", ["Нет доступа к источникам: агент не может открыть веб."]);
      return { ok: true, text: "Принято: нет доступа к источникам." };
    }
    const result = registryTransaction(deps.db, () => {
      const waiting = store.proposals(run.id);
      const room = Math.max(0, radarLimits.perRun - waiting.length);
      const screened = screenFindings(report.findings, store.findings(), waiting.filter(row => row.state === "proposed")
        .map(row => ({ findingId: row.findingId, fingerprints: row.fingerprints, legal: row.finding.legal })), radarDomains);
      const kept = screened.accepted.slice(0, room);
      const over = screened.accepted.slice(room).map(row => ({ index: row.index, title: row.finding.title, reason: "Предел находок прогона." }));
      const rejected = [...screened.rejected, ...over];
      for (const row of kept) {
        const proposal: Proposal = { id: deps.newId(), runId: run.id, findingId: row.findingId, state: "proposed", fingerprints: row.fingerprints,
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

  async function pushUrgent(run: RadarRun, findings: readonly Finding[]) {
    const settings = store.settings();
    const today = madridDay(deps.now());
    let pushed = 0;
    const notes: string[] = [];
    for (const finding of findings.filter(row => urgentPush(row, today, settings.urgentDays))) {
      const days = daysUntil(today, finding.effect.from);
      try {
        await deps.push({ title: `Радар: закон вступает в силу ${days === 0 ? "сегодня" : `через ${days} дн.`}`, body: finding.title });
        pushed += 1;
      } catch {
        notes.push(`Срочное уведомление не отправлено: «${finding.title}».`);
      }
    }
    if (!pushed && !notes.length) return;
    const latest = store.run(run.id) ?? run;
    store.putRun({ ...latest, counts: { ...latest.counts, pushed: latest.counts.pushed + pushed }, notes: [...latest.notes, ...notes.map(note)].slice(-20) });
  }

  async function submitVerdicts(context: ToolContext, report: { requestId: string } & ({ verdicts: Verdict[]; final: boolean }
    | { outcome: "no_source_access"; note: string })): Promise<ToolAnswer> {
    const run = own(report.requestId, "verifier", context);
    if (!run) return { ok: false, text: unavailableRequest };
    if ("outcome" in report) {
      registryTransaction(deps.db, () => {
        for (const row of store.proposals(run.id).filter(item => item.state === "proposed")) {
          store.putProposal({ ...row, state: "unverified", reason: "Проверяющий без доступа к источникам." });
        }
        finish(run, "no_source_access", ["Нет доступа к источникам у проверяющего: находки не проверены и владельцу не показаны."]);
      });
      return { ok: true, text: "Принято: нет доступа к источникам." };
    }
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
        const outcome = applyVerdict(current, proposal, ruling, radarDomains, iso(), deps.newId());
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
    const run = store.runs(10).find(row => isActive(row) && (requestOf(row)?.threadId === threadId) && !requestOf(row)?.closed);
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
    const settings = store.settings();
    if (!settings.projectId) return;
    const last = store.runs(50).find(run => run.trigger === "schedule")?.startedAt ?? null;
    if (!watchDue(settings, deps.now(), last)) return;
    try {
      await start("schedule");
    } catch (error) {
      if (!(error instanceof RadarError && error.code === "conflict")) throw error;
    }
  }

  return { start, submitFindings, submitVerdicts, threadSettled, tick, shown, active: () => active() !== null };
}

export type RadarRunner = ReturnType<typeof createRadarRunner>;
