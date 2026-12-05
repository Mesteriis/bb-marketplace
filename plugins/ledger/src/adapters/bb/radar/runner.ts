// A run of the weekly watch: a request with its lifetime, a researcher's thread, the proposals it submits, a verifier's
// thread on the batch, the verdicts applied to the owner's findings. One run at a time; an expired run reads as
// expired and is written so only by the next start. Nothing here writes into rules or calculations.
import { readFindingsArguments, readVerdictsArguments } from "../../../core/radar/arguments.ts";
import { maxRefusalStreak, radarLimits, type AgentRequest, type RadarRun } from "../../../core/radar/contract.ts";
import type { CatalogEntry } from "../../../core/radar/catalog.ts";
import { screenFindings } from "../../../core/radar/intake.ts";
import type { Finding, Proposal } from "../../../core/radar/model.ts";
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
  /** Stops a thread BB opened after its run had already given up on it. */
  stop(threadId: string): Promise<void>;
  push(message: { title: string; body: string }): Promise<void>;
  /** The rule catalog with the threshold versions the calculations apply now. */
  catalog(): CatalogEntry[];
  /** Resolves after `ms`: how long a start waits for BB to open a thread. */
  delay(ms: number): Promise<void>;
  now(): Date; newId(): string;
};
/** BB answers a thread start in seconds; past this the run fails and the radar is free again. */
export const spawnTimeoutMs = 60_000;
type ToolContext = { threadId: string; projectId: string };
export type ToolAnswer = { ok: boolean; text: string };

export const unavailableRequest = "Запрос радара недоступен для этого треда или истёк.";
const activeStatuses = new Set<RadarRun["status"]>(["researching", "verifying"]);
const note = (text: string) => text.slice(0, 500);
const requestOf = (run: RadarRun) => run.status === "verifying" ? run.verifier : run.researcher;
const closeRequest = (request: AgentRequest | null) => request && { ...request, closed: true };
const requestIdOf = (input: unknown) => input !== null && typeof input === "object" && "requestId" in input
  && typeof input.requestId === "string" ? input.requestId : null;
const refusedArguments = (error: string) => `Аргументы не приняты: ${error.replace(/\.$/u, "")}. Исправьте и вызовите инструмент снова.`;
const accessWas = { researcher: "Доступ был: сдайте находки или пустую пачку с final: true.", verifier: "Доступ был: сдайте вердикты с final: true." };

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
    return { requestId: crypto.randomUUID(), projectId, threadId: null, model, expiresAt: new Date(deps.now().getTime() + ttl).toISOString(), closed: false,
      refusals: { total: 0, streak: 0, reasons: [] } };
  }

  function finish(run: RadarRun, status: RadarRun["status"], extra: string[] = []): RadarRun {
    const done = { ...run, status, finishedAt: iso(), notes: [...run.notes, ...extra.map(note)].slice(-20),
      researcher: closeRequest(run.researcher), verifier: closeRequest(run.verifier) };
    store.putRun(done);
    store.record("radar", "radar.finish", { run: run.id, status });
    return done;
  }

  /** Opens the agent's thread; a start BB does not answer within `spawnTimeoutMs` fails the run, and a thread that
   * opens after that is stopped: a hung start never blocks the radar. */
  async function spawnFor(run: RadarRun, role: "researcher" | "verifier", prompt: string): Promise<RadarRun> {
    const settings = store.settings();
    const own = (role === "researcher" ? run.researcher : run.verifier)!;
    const who = role === "researcher" ? "исследователя" : "проверяющего";
    const started = deps.spawn({ projectId: own.projectId, providerId: settings.providerId, model: own.model, prompt, role,
      requestId: own.requestId, title: role === "researcher" ? "Ledger · радар: изменения законов" : "Ledger · радар: проверка находок" });
    const outcome = await Promise.race([
      started.then(value => ({ kind: "thread" as const, threadId: value.threadId }), () => ({ kind: "failed" as const })),
      deps.delay(spawnTimeoutMs).then(() => ({ kind: "timeout" as const })),
    ]);
    const latest = store.run(run.id) ?? run;
    if (outcome.kind === "timeout") {
      void started.then(value => deps.stop(value.threadId), () => undefined).catch(() => undefined);
      return finish(latest, "failed", [`BB не ответил на запуск треда ${who} за ${spawnTimeoutMs / 1000} с.`]);
    }
    if (outcome.kind === "failed") return finish(latest, "failed", [`BB не открыл тред ${who}.`]);
    const bound = role === "researcher" ? { ...latest, researcher: { ...latest.researcher!, threadId: outcome.threadId } }
      : { ...latest, verifier: { ...latest.verifier!, threadId: outcome.threadId } };
    store.putRun(bound);
    return bound;
  }

  const domains = () => [...radarDomains, ...store.settings().domains];

  /** A refused call of an agent's tool, kept on its request apart from refused findings (the first 20 reasons and
   * journal rows, then only the count); it also means the agent did reach its sources. Refused calls in a row past the
   * limit close the request: the run fails instead of waiting for the request's lifetime. */
  function refuse(run: RadarRun, role: "researcher" | "verifier", reason: string, text: string): ToolAnswer {
    const latest = store.run(run.id) ?? run;
    const mine = (role === "researcher" ? latest.researcher : latest.verifier)!;
    const { total, streak, reasons } = mine.refusals;
    const kept = reasons.length < 20;
    const refusals = { total: total + 1, streak: streak + 1, reasons: kept ? [...reasons, reason.slice(0, 1000)] : reasons };
    const updated: RadarRun = role === "researcher" ? { ...latest, researcher: { ...mine, refusals } } : { ...latest, verifier: { ...mine, refusals } };
    store.putRun(updated);
    if (kept) store.record("radar", "radar.refused", { run: run.id, role });
    if (refusals.streak >= maxRefusalStreak) {
      finish(updated, "failed", [`Сбой: агент не смог сдать ${role === "researcher" ? "находки" : "вердикты"} (${maxRefusalStreak} отказов аргументов подряд).`]);
    }
    return { ok: false, text };
  }
  /** An accepted call ends a run of refusals. */
  function accepted(run: RadarRun, role: "researcher" | "verifier"): RadarRun {
    const mine = (role === "researcher" ? run.researcher : run.verifier)!;
    if (!mine.refusals.streak) return run;
    const refusals = { ...mine.refusals, streak: 0 };
    const updated: RadarRun = role === "researcher" ? { ...run, researcher: { ...mine, refusals } } : { ...run, verifier: { ...mine, refusals } };
    store.putRun(updated);
    return updated;
  }
  const refusedBefore = (run: RadarRun, role: "researcher" | "verifier") => ((role === "researcher" ? run.researcher : run.verifier)?.refusals.total ?? 0) > 0;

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
      return await spawnFor(run, "researcher", researcherTask({ requestId: run.researcher!.requestId, today: madridDay(deps.now()),
        catalog: deps.catalog(), domains: domains(), known: store.findings() }));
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
    const next: RadarRun = { ...run, status: "verifying", researcher: closeRequest(run.researcher),
      verifier: request(settings.verifierModel, run.researcher!.projectId) };
    store.putRun(next);
    return spawnFor(next, "verifier", verifierTask({ requestId: next.verifier!.requestId, today: madridDay(deps.now()), domains: domains(),
      proposals: waiting }));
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
    const last = store.runs(50).find(run => run.trigger === "schedule")?.startedAt ?? null;
    if (!watchDue(settings, deps.now(), last)) return;
    // A scheduled run that does not start is said in the journal of runs, never swallowed.
    const missed = (status: "not_configured" | "skipped", note: string) => {
      store.putRun({ id: crypto.randomUUID(), trigger: "schedule", startedAt: iso(), finishedAt: iso(), status, researcher: null,
        verifier: null, counts: { proposed: 0, verified: 0, rejected: 0, duplicates: 0, droppedSources: 0, pushed: 0 }, rejections: [], notes: [note] });
      store.record("radar", `radar.${status}`, {});
    };
    if (!settings.projectId) {
      missed("not_configured", "Не настроен проект BB для тредов радара: прогон по расписанию не запущен.");
      return;
    }
    try {
      await start("schedule");
    } catch (error) {
      if (!(error instanceof RadarError && error.code === "conflict")) throw error;
      missed("skipped", "Пропущено: прогон уже идёт.");
    }
  }

  return { start, submitFindings, submitVerdicts, threadSettled, tick, shown, active: () => active() !== null };
}

export type RadarRunner = ReturnType<typeof createRadarRunner>;
