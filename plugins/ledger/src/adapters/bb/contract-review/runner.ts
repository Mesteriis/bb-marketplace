// The queue of contract assessments. A run over one file (by sha256) at a time and one run at work in all: queued →
// assessing (the file's text, the model probe, the assessor's thread) → reviewing (the reviewer's thread) → done, or an
// honest stop (no text, too long, model unavailable, not configured, unsupported, failed, expired). The agents answer only
// through their strict tools, from their own thread and project, with their own requestId within its lifetime; every
// quote and clause of the answer is checked against the masked text before anything is stored. Nothing is applied.
import {
  maxRefusalStreak, type AgentRequest, type ReviewProfile, type ReviewRun, type StoredAssessment,
} from "../../../core/contract-review/contract.ts";
import { readAssessmentArguments, readReviewArguments, screenAssessment } from "../../../core/contract-review/intake.ts";
import { lifecycleItemIds } from "../../../core/contract-review/lifecycle.ts";
import { maskIdentifiers } from "../../../core/contract-review/masking.ts";
import { assessorTask, reviewerTask } from "../../../core/contract-review/prompts.ts";
import { readContractText } from "../../../core/contract-review/text.ts";
import { noPersonalProject } from "../agent-run/personal.ts";
import { requestIdOf, refusedArguments, spawnTimeoutMs, spawnWithin, type AgentThreadRequest, type ToolAnswer } from "../agent-run/spawn.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { activeStatuses, type ContractReviewStore } from "./store.ts";
import type { FileLines } from "./text-source.ts";

/** The reviewer is not started without BB's personal project: the run ends with the assessment, the review missing. */
const noReviewProject = `${noPersonalProject} Проверка не состоялась.`;

export class ReviewError extends Error {
  readonly code: "invalid" | "conflict" | "not_found" | "forbidden";
  constructor(code: ReviewError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type ContractFile = { id: string; name: string; sha256: string };
export type ReviewRole = "assessor" | "reviewer";
export type ModelProbe = { ok: true } | { ok: false; reason: string };
export type RunnerDeps = {
  db: ImportDatabase; store: ContractReviewStore;
  /** The file a new assessment reads: the last signed file of the contract's last version. */
  latestFile(contractId: string): ContractFile | null;
  readFile(fileId: string): Uint8Array;
  extract(bytes: Uint8Array): Promise<FileLines>;
  profile(contractId: string): ReviewProfile;
  /** BB's personal project, where every agent thread opens (agent-run/personal.ts); `null` — BB named none. */
  agentProject(): Promise<string | null>;
  /** Whether the provider offers the model now (BB's model list for the project). */
  probe(projectId: string, providerId: string, model: string): Promise<ModelProbe>;
  spawn(request: AgentThreadRequest): Promise<{ threadId: string }>;
  /** The state of a thread now (after a restart): `ended` — idle, archived or gone; `failed` — stopped with an error. */
  threadState?(threadId: string): Promise<"working" | "ended" | "failed" | "unknown">;
  stop(threadId: string): Promise<void>;
  delay(ms: number): Promise<void>;
  now(): Date;
};
export type ToolContext = { threadId: string; projectId: string };

export const unavailableRequest = "Запрос оценки недоступен для этого треда или истёк.";
const note = (text: string) => text.slice(0, 300);
const roleWords: Record<ReviewRole, string> = { assessor: "оценщик", reviewer: "проверяющий" };
const failedStatuses = new Set<ReviewRun["status"]>(["failed", "expired", "no_text", "too_long", "model_unavailable", "not_configured", "unsupported",
  "not_accepted"]);

export function createReviewRunner(deps: RunnerDeps) {
  const { store } = deps;
  const iso = () => deps.now().toISOString();
  let chain: Promise<void> = Promise.resolve();
  let working = false;


  const requestOf = (run: ReviewRun, role: ReviewRole) => role === "assessor" ? run.assessor : run.reviewer;
  const live = (request: AgentRequest | null, at = iso()) => !!request && !request.closed && request.expiresAt > at;
  /** As the owner reads it: a run at work past its request's lifetime is expired. Writes nothing. */
  const shown = (run: ReviewRun): ReviewRun => (run.status === "assessing" && run.assessor?.threadId && !live(run.assessor))
    || (run.status === "reviewing" && !live(run.reviewer)) ? { ...run, status: run.status === "reviewing" ? "done" : "expired",
    reviewMissing: run.status === "reviewing" ? true : run.reviewMissing } : run;

  function request(model: string, projectId: string): AgentRequest {
    const ttl = store.settings().requestTtlMinutes * 60_000;
    return { requestId: crypto.randomUUID(), projectId, threadId: null, model, expiresAt: new Date(deps.now().getTime() + ttl).toISOString(),
      closed: false, refusals: { total: 0, streak: 0 } };
  }
  const close = (value: AgentRequest | null) => value && { ...value, closed: true };

  function finish(run: ReviewRun, status: ReviewRun["status"], notes: string[] = [], extra: Partial<ReviewRun> = {}): ReviewRun {
    const done: ReviewRun = { ...run, ...extra, status, finishedAt: iso(), notes: [...run.notes, ...notes.map(note)].slice(-20),
      assessor: close(run.assessor), reviewer: close(run.reviewer) };
    store.putRun(done);
    store.record("contract-review", "contractReview.finish", { run: run.id, contract: run.contractId, status });
    schedule();
    return done;
  }

  /** Runs past their request's lifetime are written as the owner already reads them. */
  function closeStale() {
    for (const run of store.open()) {
      const now = shown(run);
      if (now.status === "expired") finish(run, "expired", ["Срок запроса оценщика истёк."]);
      else if (run.status === "reviewing" && now.status === "done") finish(run, "done", ["Проверяющий не сдал вердиктов: проверка не состоялась."], { reviewMissing: true });
    }
  }

  /** Puts a run in the queue, or returns the run already there for the same file. */
  function enqueue(contractId: string, trigger: ReviewRun["trigger"]): { run: ReviewRun; created: boolean } {
    const file = deps.latestFile(contractId);
    if (!file) throw new ReviewError("invalid", "К договору не приложен подписанный файл: оценивать нечего.");
    const result = registryTransaction(deps.db, () => {
      closeStale();
      const open = store.open().find(row => row.contractId === contractId && row.sha256 === file.sha256);
      if (open) return { run: open, created: false };
      const last = store.lastOfFile(contractId, file.sha256);
      if (last && (trigger === "upload" || trigger === "manual")) return { run: last, created: false };
      if (last && trigger === "retry" && !failedStatuses.has(shown(last).status)) return { run: last, created: false };
      const run: ReviewRun = { id: crypto.randomUUID(), contractId, fileId: file.id, sha256: file.sha256, trigger, status: "queued", queuedAt: iso(),
        startedAt: null, finishedAt: null, assessor: null, reviewer: null, assessmentId: null, rejected: [], notes: [], reviewMissing: false };
      store.putRun(run);
      store.record("contract-review", "contractReview.queue", { run: run.id, contract: contractId, trigger });
      return { run, created: true };
    });
    if (result.created) schedule();
    return result;
  }

  /** The next step of the queue, after whatever runs now. */
  function schedule() {
    chain = chain.then(pump, pump).catch(() => undefined);
    return chain;
  }

  /** Expired requests closed; the next queued run started when nothing is at work. */
  async function pump() {
    if (working) return;
    working = true;
    try {
      closeStale();
      if (store.open().some(row => row.status !== "queued")) return;
      const next = store.open().find(row => row.status === "queued");
      if (next) await process(next);
    } finally {
      working = false;
    }
  }

  async function process(queued: ReviewRun) {
    const settings = store.settings();
    let run: ReviewRun = { ...queued, status: "assessing", startedAt: iso() };
    store.putRun(run);
    store.record("contract-review", "contractReview.start", { run: run.id, contract: run.contractId });
    const projectId = await deps.agentProject().catch(() => null);
    if (!projectId) return finish(run, "not_configured", [noPersonalProject]);
    // The file is read at every run (the owner's notices about it are said each time); the masking is deterministic,
    // so the labels of earlier versions stay the same.
    let lines: FileLines;
    try {
      lines = await deps.extract(deps.readFile(run.fileId));
    } catch {
      return finish(run, "failed", ["Файл договора не прочитан на сервере."]);
    }
    if (lines.kind === "unsupported") return finish(run, "unsupported", [lines.reason]);
    if (lines.kind === "failed") return finish(run, "failed", [lines.reason]);
    if (lines.notices?.length) {
      run = { ...run, notes: [...run.notes, ...lines.notices.map(note)].slice(-20) };
      store.putRun(run);
    }
    const read = readContractText(lines.lines);
    if (read.kind === "no_text") return finish(run, "no_text", ["В файле нет текста: загрузите распознанную копию."]);
    if (read.kind === "too_long") {
      return finish(run, "too_long", [`Текст договора не поместился: ${read.chars} знаков при пределе ${read.max}. Оценка куска не делается.`]);
    }
    const hide = store.settings().maskNumbers;
    // Page boundaries of a PDF hold for the text when it keeps the reader's lines one for one (a PDF has no empty lines).
    const pageStarts = lines.pageStarts && read.text.split("\n").length === lines.lines.length ? lines.pageStarts : [];
    const text = maskIdentifiers(read.text, { hide, pageStarts });
    if (!hide) {
      run = { ...run, unmasked: true, notes: [...run.notes, "IBAN и почта не скрывались: настройка «Скрывать IBAN и почту» выключена."].slice(-20) };
      store.putRun(run);
    }
    store.putText(run.sha256, text.masked, text.labels);
    const probe = await deps.probe(projectId, settings.providerId, settings.model).catch(() => ({ ok: false as const, reason: "BB не ответил о моделях провайдера." }));
    if (!probe.ok) return finish(run, "model_unavailable", [`Модель оценки ${settings.model} (${settings.providerId}) недоступна: ${probe.reason}`]);
    run = { ...run, assessor: request(settings.model, projectId) };
    store.putRun(run);
    const prompt = assessorTask({ requestId: run.assessor!.requestId, text: text.masked, hidden: hide,
      context: { ...deps.profile(run.contractId), country: "ES", status: "autonomo", language: "ru" } });
    await spawnFor(run, "assessor", prompt);
  }

  async function spawnFor(run: ReviewRun, role: ReviewRole, prompt: string) {
    const settings = store.settings();
    const own = requestOf(run, role)!;
    const title = `Ledger · оценка договора · ${roleWords[role]} · ${iso().slice(0, 10).split("-").reverse().join(".")}`;
    const outcome = await spawnWithin(deps.spawn({ projectId: own.projectId, providerId: settings.providerId, model: own.model, prompt, title,
      hidden: !settings.showThreads, pluginMetadata: { contractReview: { role, requestId: own.requestId } } }), deps);
    const latest = store.run(run.id) ?? run;
    const who = role === "assessor" ? "оценщика" : "проверяющего";
    if (outcome.kind !== "thread") {
      const text = outcome.kind === "timeout" ? `BB не ответил на запуск треда ${who} за ${spawnTimeoutMs / 1000} с.` : `BB не открыл тред ${who}.`;
      return role === "assessor" ? finish(latest, "failed", [text]) : finish(latest, "done", [text, "Проверка не состоялась."], { reviewMissing: true });
    }
    const mine = requestOf(latest, role);
    const bound: ReviewRun = role === "assessor" ? { ...latest, assessor: { ...mine!, threadId: outcome.threadId } }
      : { ...latest, reviewer: { ...mine!, threadId: outcome.threadId } };
    store.putRun(bound);
    return bound;
  }

  /** The run whose open request of this role carries the id, called from its own thread and project. */
  function own(requestId: string, role: ReviewRole, context: ToolContext) {
    const run = store.open().find(row => requestOf(row, role)?.requestId === requestId);
    const mine = run && requestOf(run, role);
    const status = role === "assessor" ? "assessing" : "reviewing";
    if (!run || !mine || run.status !== status || !live(mine) || mine.threadId !== context.threadId || mine.projectId !== context.projectId) return null;
    return run;
  }

  function refuse(run: ReviewRun, role: ReviewRole, text: string): ToolAnswer {
    const mine = requestOf(run, role)!;
    const refusals = { total: mine.refusals.total + 1, streak: mine.refusals.streak + 1 };
    const updated: ReviewRun = role === "assessor" ? { ...run, assessor: { ...mine, refusals } } : { ...run, reviewer: { ...mine, refusals } };
    store.putRun(updated);
    store.record("contract-review", "contractReview.refused", { run: run.id, role });
    if (refusals.streak >= maxRefusalStreak) {
      if (role === "assessor") finish(updated, "failed", [`Сбой: оценщик не смог сдать оценку (${maxRefusalStreak} отказов аргументов подряд).`]);
      else finish(updated, "done", [`Проверяющий не смог сдать вердикты (${maxRefusalStreak} отказов подряд): проверка не состоялась.`], { reviewMissing: true });
    }
    return { ok: false, text };
  }

  async function submitAssessment(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    // The reviewer opens in BB's personal project — also for a run whose assessor opened in a project chosen before
    // (each request keeps its own project, which its tools are checked against). Asked before anything is read: no
    // waiting between the check of the request and its transaction.
    const reviewProject = await deps.agentProject().catch(() => null);
    const read = readAssessmentArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "assessor", context);
    if (!found) return { ok: false, text: read.ok ? unavailableRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "assessor", refusedArguments(read.error));
    const text = store.text(found.sha256);
    if (!text) return refuse(found, "assessor", "Текст договора недоступен в Ledger.");
    const { assessment, rejected } = screenAssessment(read.value, text.masked);
    const offered = read.value.terms.length + read.value.risks.length + read.value.disagreements.length;
    const kept = assessment.terms.length + assessment.risks.length + assessment.disagreements.length;
    const extra = { labels: text.labels, ...found.unmasked ? { unmasked: true as const } : {} };
    if (kept === 0) {
      // Nothing passed the check of quotes, or nothing was sent: the version is kept for the record, the earlier
      // assessment stays current.
      const reason = offered === 0 ? "empty" as const : "all_rejected" as const;
      const why = reason === "empty" ? "пустой ответ (ни одного условия, риска и пункта протокола)" : `все пункты отклонены проверкой цитат (${rejected.length})`;
      registryTransaction(deps.db, () => {
        const stored: StoredAssessment = { id: crypto.randomUUID(), contractId: found.contractId, runId: found.id, fileId: found.fileId, sha256: found.sha256,
          version: store.nextVersion(found.contractId), createdAt: iso(), model: found.assessor!.model, reviewModel: null, body: assessment, notAccepted: true,
          notAcceptedReason: reason, ...extra };
        store.putAssessment(stored);
        store.record("contract-review", "contractReview.notAccepted", { run: found.id, contract: found.contractId, version: stored.version, rejected: rejected.length, reason });
        finish({ ...found, assessmentId: stored.id, rejected: rejected.slice(0, 200), notAcceptedReason: reason }, "not_accepted",
          [`Оценка не принята: ${why}. Текущей остаётся прежняя версия.`]);
      });
      return { ok: true, text: reason === "empty" ? "Оценка не принята: пустой ответ."
        : `Оценка не принята: все пункты отклонены (${rejected.map(row => `${row.kind}[${row.index}] — ${row.reason}`).join("; ")}).` };
    }
    const result = registryTransaction(deps.db, () => {
      const stored: StoredAssessment = { id: crypto.randomUUID(), contractId: found.contractId, runId: found.id, fileId: found.fileId, sha256: found.sha256,
        version: store.nextVersion(found.contractId), createdAt: iso(), model: found.assessor!.model, reviewModel: null, body: assessment, ...extra };
      store.putAssessment(stored);
      store.record("contract-review", "contractReview.assessment", { run: found.id, contract: found.contractId, version: stored.version,
        terms: assessment.terms.length, risks: assessment.risks.length, items: assessment.disagreements.length, rejected: rejected.length });
      // No personal project named: the reviewer is not tried anywhere else (small slice 7, item 13); the assessment stays.
      if (!reviewProject) {
        finish({ ...found, assessmentId: stored.id, rejected: rejected.slice(0, 200) }, "done", [noReviewProject], { reviewMissing: true });
        return null;
      }
      const next: ReviewRun = { ...found, status: "reviewing", assessmentId: stored.id, rejected: rejected.slice(0, 200), assessor: close(found.assessor),
        reviewer: request(store.settings().reviewModel, reviewProject) };
      store.putRun(next);
      return { next, stored };
    });
    if (result) void startReview(result.next, result.stored, text.masked);
    const refusedText = rejected.length ? ` Отклонено ${rejected.length}: ${rejected.map(row => `${row.kind}[${row.index}] — ${row.reason}`).join("; ")}.` : "";
    return { ok: true, text: `Принято: условий ${assessment.terms.length}, рисков ${assessment.risks.length}, пунктов протокола ${assessment.disagreements.length}.${refusedText}` };
  }

  async function startReview(run: ReviewRun, stored: StoredAssessment, masked: string) {
    const settings = store.settings();
    const probe = await deps.probe(run.reviewer!.projectId, settings.providerId, settings.reviewModel)
      .catch(() => ({ ok: false as const, reason: "BB не ответил о моделях провайдера." }));
    if (!probe.ok) {
      finish(store.run(run.id) ?? run, "done", [`Модель проверки ${settings.reviewModel} недоступна: ${probe.reason} Проверка не состоялась.`], { reviewMissing: true });
      return;
    }
    if (!stored.body.risks.length && !stored.body.disagreements.length && !stored.body.lifecycle) {
      finish(store.run(run.id) ?? run, "done", ["Проверять нечего: нет рисков и пунктов протокола."]);
      return;
    }
    await spawnFor(store.run(run.id) ?? run, "reviewer", reviewerTask({ requestId: run.reviewer!.requestId, text: masked, hidden: !run.unmasked, assessment: stored.body }));
  }

  async function submitReview(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const read = readReviewArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "reviewer", context);
    if (!found) return { ok: false, text: read.ok ? unavailableRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "reviewer", refusedArguments(read.error));
    const assessment = found.assessmentId ? store.assessment(found.assessmentId) : null;
    if (!assessment) return refuse(found, "reviewer", "Оценка недоступна в Ledger.");
    const known = new Set([...assessment.body.risks.map(row => row.id), ...assessment.body.disagreements.map(row => row.id),
      ...assessment.body.lifecycle ? lifecycleItemIds : []]);
    const kept = read.value.verdicts.filter(row => known.has(row.itemId));
    const ignored = read.value.verdicts.length - kept.length;
    registryTransaction(deps.db, () => {
      for (const row of kept) store.putVerdict(assessment.id, { itemId: row.itemId, verdict: row.verdict, note: row.note });
      store.record("contract-review", "contractReview.verdicts", { run: found.id, contract: found.contractId, kept: kept.length, ignored });
      finish(found, "done", ignored ? [`Вердиктов не к пунктам оценки: ${ignored}.`] : []);
    });
    return { ok: true, text: `Принято вердиктов ${kept.length}${ignored ? `, не к пунктам оценки ${ignored}` : ""}.` };
  }

  /** A thread of an open request stopped: an assessor without an answer fails the run; a reviewer without verdicts leaves
   * the assessment unreviewed. */
  async function threadSettled(threadId: string, outcome: "idle" | "failed", error: string | null) {
    const run = store.open().find(row => (row.status === "assessing" && row.assessor?.threadId === threadId && live(row.assessor))
      || (row.status === "reviewing" && row.reviewer?.threadId === threadId && live(row.reviewer)));
    if (!run) return;
    const why = outcome === "failed" ? `остановился с ошибкой${error ? `: ${error.slice(0, 120)}` : ""}` : "завершил работу";
    if (run.status === "assessing") finish(run, "failed", [`Тред оценщика ${why}, не сдав оценку.`]);
    else finish(run, "done", [`Тред проверяющего ${why}, не сдав вердиктов: проверка не состоялась.`], { reviewMissing: true });
  }

  /**
   * After a restart nothing waits for a request's lifetime: a start without its thread goes back to the queue; a run
   * that was handing its assessment to the reviewer starts the reviewer again, or — the assessment or the text gone —
   * fails honestly (the owner may «Повторить»). A run whose thread lives stays: its thread answers this process.
   */
  async function resumeInterrupted() {
    // A bound thread that ended while the plugin was off: its end is read now, not after the request's lifetime.
    for (const run of store.open()) {
      const request = run.status === "assessing" ? run.assessor : run.status === "reviewing" ? run.reviewer : null;
      if (!request?.threadId || !deps.threadState || !live(request)) continue;
      const state = await deps.threadState(request.threadId).catch(() => "unknown" as const);
      if (state === "ended" || state === "failed") await threadSettled(request.threadId, state === "failed" ? "failed" : "idle", null);
    }
    for (const run of store.open()) {
      if (run.status === "assessing" && !run.assessor?.threadId) {
        store.putRun({ ...run, status: "queued", assessor: null, startedAt: null });
        store.record("contract-review", "contractReview.resume", { run: run.id, contract: run.contractId, step: "queued" });
      } else if (run.status === "reviewing" && !run.reviewer?.threadId) {
        const stored = run.assessmentId ? store.assessment(run.assessmentId) : null;
        const text = store.text(run.sha256);
        if (!stored || !text || !run.assessor) {
          finish(run, "failed", ["Перезапуск плагина прервал передачу оценки проверяющему: повторите оценку."]);
          continue;
        }
        const reviewProject = await deps.agentProject().catch(() => null);
        if (!reviewProject) {
          finish(run, "done", [noReviewProject], { reviewMissing: true });
          continue;
        }
        const next: ReviewRun = { ...run, reviewer: request(store.settings().reviewModel, reviewProject) };
        store.putRun(next);
        store.record("contract-review", "contractReview.resume", { run: run.id, contract: run.contractId, step: "reviewing" });
        await startReview(next, stored, text.masked);
      }
    }
  }
  chain = chain.then(resumeInterrupted).then(pump).catch(() => undefined);

  return { enqueue, schedule, shown, submitAssessment, submitReview, threadSettled, tick: schedule,
    /** Resolves when the queue has done what it can now (tests and RPC answers that wait for a start). */
    settled: () => chain,
    queuePosition(runId: string) {
      const queued = store.open().filter(row => row.status === "queued");
      const index = queued.findIndex(row => row.id === runId);
      return index < 0 ? null : index + 1;
    },
    isOpen: (run: ReviewRun) => activeStatuses.has(shown(run).status),
    isFailed: (run: ReviewRun) => failedStatuses.has(shown(run).status),
  };
}

export type ReviewRunner = ReturnType<typeof createReviewRunner>;
