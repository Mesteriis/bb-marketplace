// The queue of quick-action packages, by the same rules as the assessment's: one run at work, a hidden thread in BB's
// personal project, the drafting agent and then the reviewer answer only through their strict tools, from their own thread
// and project, with their own requestId within its lifetime. Every quote of the package is checked against the masked
// text of the assessment before anything is stored. Nothing is sent and nothing is signed.
import { actionDeadlines, type ActionDeadlines } from "../../../core/contract-review/actions.ts";
import { maxRefusalStreak, type AgentRequest, type ReviewProfile } from "../../../core/contract-review/contract.ts";
import { packageReviewerTask, packageTask, readPackageArguments, readPackageReviewArguments, screenPackage,
  type AcceptedEdit, type ActionForm, type PackageBody } from "../../../core/contract-review/package.ts";
import type { PackageRun, StoredPackage } from "../../../core/contract-review/package-run.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { protocolRows } from "../../../core/contract-review/protocol.ts";
import { noPersonalProject } from "../agent-run/personal.ts";
import { requestIdOf, refusedArguments, spawnTimeoutMs, spawnWithin, type AgentThreadRequest, type ToolAnswer } from "../agent-run/spawn.ts";
import type { ModelProbe, ToolContext } from "../contract-review/runner.ts";
import { ReviewError } from "../contract-review/runner.ts";
import type { ContractReviewStore } from "../contract-review/store.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { openActionStatuses, type ContractActionStore } from "./store.ts";

export type ActionRole = "drafter" | "reviewer";
export type ActionRunnerDeps = {
  db: ImportDatabase; store: ContractActionStore; reviews: ContractReviewStore;
  profile(contractId: string): ReviewProfile;
  agentProject(): Promise<string | null>;
  probe(projectId: string, providerId: string, model: string): Promise<ModelProbe>;
  spawn(request: AgentThreadRequest): Promise<{ threadId: string }>;
  threadState?(threadId: string): Promise<"working" | "ended" | "failed" | "unknown">;
  /** The final invoice's draft of a termination: never issued, never numbered; `invoiceId: null` — none, the note says why. */
  finalInvoice?(contractId: string, date: string): { invoiceId: string | null; note: string };
  stop(threadId: string): Promise<void>;
  delay(ms: number): Promise<void>;
  now(): Date;
};

export const unavailablePackageRequest = "Запрос комплекта недоступен для этого треда или истёк.";
const note = (text: string) => text.slice(0, 300);
const roleWords: Record<ActionRole, string> = { drafter: "составитель", reviewer: "проверяющий" };
/** The plugin's day (Europe/Madrid), as every other date of Ledger. */
const today = (now: Date) => ledgerDay(now);

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function createActionRunner(deps: ActionRunnerDeps) {
  const { store, reviews } = deps;
  const iso = () => deps.now().toISOString();
  let chain: Promise<void> = Promise.resolve();
  let working = false;

  const requestOf = (run: PackageRun, role: ActionRole) => role === "drafter" ? run.drafter : run.reviewer;
  const live = (request: AgentRequest | null, at = iso()) => !!request && !request.closed && request.expiresAt > at;
  /** As the owner reads it: a drafter past its lifetime — expired; a reviewer past it — the package stands unreviewed. */
  const shown = (run: PackageRun): PackageRun => (run.status === "preparing" && run.drafter?.threadId && !live(run.drafter))
    || (run.status === "reviewing" && !live(run.reviewer)) ? { ...run, status: run.status === "reviewing" ? "done" : "expired",
    reviewMissing: run.status === "reviewing" ? true : run.reviewMissing } : run;

  function request(model: string, projectId: string): AgentRequest {
    const ttl = reviews.settings().requestTtlMinutes * 60_000;
    return { requestId: crypto.randomUUID(), projectId, threadId: null, model, expiresAt: new Date(deps.now().getTime() + ttl).toISOString(),
      closed: false, refusals: { total: 0, streak: 0 } };
  }
  const close = (value: AgentRequest | null) => value && { ...value, closed: true };

  function finish(run: PackageRun, status: PackageRun["status"], notes: string[] = [], extra: Partial<PackageRun> = {}): PackageRun {
    const done: PackageRun = { ...run, ...extra, status, finishedAt: iso(), notes: [...run.notes, ...notes.map(note)].slice(-20),
      drafter: close(run.drafter), reviewer: close(run.reviewer) };
    store.putRun(done);
    store.record("contract-actions", "contractAction.finish", { run: run.id, contract: run.contractId, status });
    schedule();
    return done;
  }

  function closeStale() {
    for (const run of store.open()) {
      const now = shown(run);
      if (now.status === "expired") finish(run, "expired", ["Срок запроса составителя истёк."]);
      else if (run.status === "reviewing" && now.status === "done") finish(run, "done", ["Проверяющий не сдал вердиктов: проверка не состоялась."], { reviewMissing: true });
    }
  }

  /** The assessment an action rests on: of this contract, accepted, with the section «lifecycle». */
  function assessmentOf(contractId: string, assessmentId: string) {
    const stored = reviews.assessment(assessmentId);
    if (!stored || stored.contractId !== contractId) throw new ReviewError("not_found", "Оценка не найдена у этого договора.");
    if (stored.notAccepted) throw new ReviewError("invalid", "Эта версия оценки не принята: действие строится на принятой оценке.");
    if (!stored.body.lifecycle) throw new ReviewError("invalid", "В этой оценке нет раздела «Расторжение, продление, изменение условий»: оцените договор заново.");
    return { ...stored, lifecycle: stored.body.lifecycle };
  }

  /** The deadlines of the owner's form, computed by code for today. */
  function preview(contractId: string, assessmentId: string, form: ActionForm): ActionDeadlines {
    const stored = assessmentOf(contractId, assessmentId);
    return actionDeadlines({ kind: form.kind, section: stored.lifecycle, date: form.date, today: today(deps.now()), ground: form.ground });
  }

  /** The protocol's items the owner kept (with the owner's own wording where written): the amendment's edits. */
  function editsOf(assessmentId: string): AcceptedEdit[] {
    const stored = reviews.assessment(assessmentId);
    if (!stored) return [];
    return protocolRows(stored.body, reviews.decisions(stored.id), {}).map(row => ({ clause: row.clause, counterparty: row.counterparty, proposed: row.proposed }));
  }

  /** Puts a package in the queue, or returns the run with the same inputs (not one that ended in error). */
  async function enqueue(contractId: string, assessmentId: string, form: ActionForm): Promise<{ run: PackageRun; created: boolean }> {
    const deadlines = preview(contractId, assessmentId, form);
    const edits = form.kind === "amend" ? editsOf(assessmentId) : [];
    if (form.kind === "amend" && !edits.length && !form.comment) {
      throw new ReviewError("invalid", "Для изменения условий нужны принятые правки протокола или ваш комментарий: что изменить.");
    }
    // The deadlines are part of the inputs: the same form on another day is counted anew (review 1, point 5).
    const key = await sha256(JSON.stringify({ assessmentId, form, edits, deadlines }));
    const result = registryTransaction(deps.db, () => {
      closeStale();
      const last = store.lastOfKey(key);
      if (last && (openActionStatuses.has(shown(last).status) || shown(last).status === "done")) return { run: last, created: false };
      const run: PackageRun = { id: crypto.randomUUID(), contractId, assessmentId, key, form, deadlines, status: "queued", queuedAt: iso(),
        startedAt: null, finishedAt: null, drafter: null, reviewer: null, packageId: null, rejected: [], notes: [], reviewMissing: false, pushedAt: null };
      store.putRun(run);
      store.record("contract-actions", "contractAction.queue", { run: run.id, contract: contractId, kind: form.kind });
      return { run, created: true };
    });
    if (result.created) schedule();
    return result;
  }

  function schedule() {
    chain = chain.then(pump, pump).catch(() => undefined);
    return chain;
  }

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

  async function process(queued: PackageRun) {
    const settings = reviews.settings();
    let run: PackageRun = { ...queued, status: "preparing", startedAt: iso() };
    store.putRun(run);
    store.record("contract-actions", "contractAction.start", { run: run.id, contract: run.contractId });
    const projectId = await deps.agentProject().catch(() => null);
    if (!projectId) return finish(run, "not_configured", [noPersonalProject]);
    const stored = reviews.assessment(run.assessmentId);
    const text = stored && reviews.text(stored.sha256);
    if (!stored?.body.lifecycle || !text) return finish(run, "failed", ["Оценка или текст договора недоступны в Ledger: оцените договор заново."]);
    const probe = await deps.probe(projectId, settings.providerId, settings.model).catch(() => ({ ok: false as const, reason: "BB не ответил о моделях провайдера." }));
    if (!probe.ok) return finish(run, "model_unavailable", [`Модель ${settings.model} (${settings.providerId}) недоступна: ${probe.reason}`]);
    run = { ...run, drafter: request(settings.model, projectId) };
    store.putRun(run);
    const prompt = packageTask({ requestId: run.drafter!.requestId, text: text.masked, hidden: !stored.unmasked, form: run.form, deadlines: run.deadlines,
      section: stored.body.lifecycle, edits: run.form.kind === "amend" ? editsOf(run.assessmentId) : [],
      context: { ...deps.profile(run.contractId), country: "ES", status: "autonomo", language: "ru" } });
    await spawnFor(run, "drafter", prompt);
  }

  async function spawnFor(run: PackageRun, role: ActionRole, prompt: string) {
    const settings = reviews.settings();
    const own = requestOf(run, role)!;
    const title = `Ledger · комплект по договору · ${roleWords[role]} · ${iso().slice(0, 10).split("-").reverse().join(".")}`;
    const outcome = await spawnWithin(deps.spawn({ projectId: own.projectId, providerId: settings.providerId, model: own.model, prompt, title,
      hidden: !settings.showThreads, pluginMetadata: { contractAction: { role, requestId: own.requestId } } }), deps);
    const latest = store.run(run.id) ?? run;
    const who = role === "drafter" ? "составителя" : "проверяющего";
    if (outcome.kind !== "thread") {
      const text = outcome.kind === "timeout" ? `BB не ответил на запуск треда ${who} за ${spawnTimeoutMs / 1000} с.` : `BB не открыл тред ${who}.`;
      return role === "drafter" ? finish(latest, "failed", [text]) : finish(latest, "done", [text, "Проверка не состоялась."], { reviewMissing: true });
    }
    const mine = requestOf(latest, role)!;
    const bound: PackageRun = role === "drafter" ? { ...latest, drafter: { ...mine, threadId: outcome.threadId } }
      : { ...latest, reviewer: { ...mine, threadId: outcome.threadId } };
    store.putRun(bound);
    return bound;
  }

  function own(requestId: string, role: ActionRole, context: ToolContext) {
    const run = store.open().find(row => requestOf(row, role)?.requestId === requestId);
    const mine = run && requestOf(run, role);
    const status = role === "drafter" ? "preparing" : "reviewing";
    if (!run || !mine || run.status !== status || !live(mine) || mine.threadId !== context.threadId || mine.projectId !== context.projectId) return null;
    return run;
  }

  function refuse(run: PackageRun, role: ActionRole, text: string): ToolAnswer {
    const mine = requestOf(run, role)!;
    const refusals = { total: mine.refusals.total + 1, streak: mine.refusals.streak + 1 };
    const updated: PackageRun = role === "drafter" ? { ...run, drafter: { ...mine, refusals } } : { ...run, reviewer: { ...mine, refusals } };
    store.putRun(updated);
    store.record("contract-actions", "contractAction.refused", { run: run.id, role });
    if (refusals.streak >= maxRefusalStreak) {
      if (role === "drafter") finish(updated, "failed", [`Составитель не смог сдать комплект (${maxRefusalStreak} отказов аргументов подряд).`]);
      else finish(updated, "done", [`Проверяющий не смог сдать вердикты (${maxRefusalStreak} отказов подряд): проверка не состоялась.`], { reviewMissing: true });
    }
    return { ok: false, text };
  }

  async function submitPackage(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const reviewProject = await deps.agentProject().catch(() => null);
    const read = readPackageArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "drafter", context);
    if (!found) return { ok: false, text: read.ok ? unavailablePackageRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "drafter", refusedArguments(read.error));
    const assessment = reviews.assessment(found.assessmentId);
    const text = assessment && reviews.text(assessment.sha256);
    if (!assessment || !text) return refuse(found, "drafter", "Текст договора недоступен в Ledger.");
    const { body, rejected } = screenPackage(read.value, text.masked, found.deadlines);
    const packageId = crypto.randomUUID();
    const invoiceDraft = found.form.kind === "terminate" && deps.finalInvoice
      ? deps.finalInvoice(found.contractId, found.form.date) : null;
    const next = registryTransaction(deps.db, () => {
      const stored: StoredPackage = { id: packageId, runId: found.id, contractId: found.contractId, assessmentId: found.assessmentId, kind: found.form.kind,
        version: store.nextVersion(found.contractId, found.form.kind), createdAt: iso(), model: found.drafter!.model, form: found.form,
        deadlines: found.deadlines, body, invoiceDraft };
      store.putPackage(stored);
      const run: PackageRun = { ...found, status: "reviewing", packageId, rejected: rejected.slice(0, 50), drafter: close(found.drafter),
        reviewer: request(reviews.settings().reviewModel, reviewProject ?? found.drafter!.projectId),
        notes: [...found.notes, ...rejected.length ? [note(`Ссылок на пункты отклонено проверкой цитат: ${rejected.length}.`)] : []].slice(-20) };
      store.putRun(run);
      store.record("contract-actions", "contractAction.package", { run: found.id, contract: found.contractId, kind: found.form.kind, version: stored.version,
        references: body.references.length, rejected: rejected.length, late: body.checklist.filter(row => row.late).length, invoice: invoiceDraft?.invoiceId ?? null });
      return run;
    });
    void startReview(next, body, text.masked, !assessment.unmasked);
    const refusedText = rejected.length ? ` Отклонено ссылок ${rejected.length}: ${rejected.map(row => `references[${row.index}] — ${row.reason}`).join("; ")}.` : "";
    return { ok: true, text: `Комплект принят: ссылок ${body.references.length}, шагов ${body.checklist.length}, последствий ${body.consequences.length}.${refusedText}` };
  }

  async function startReview(run: PackageRun, body: PackageBody, masked: string, hidden: boolean) {
    const settings = reviews.settings();
    const probe = await deps.probe(run.reviewer!.projectId, settings.providerId, settings.reviewModel)
      .catch(() => ({ ok: false as const, reason: "BB не ответил о моделях провайдера." }));
    if (!probe.ok) {
      finish(store.run(run.id) ?? run, "done", [`Модель проверки ${settings.reviewModel} недоступна: ${probe.reason} Проверка не состоялась.`], { reviewMissing: true });
      return;
    }
    await spawnFor(store.run(run.id) ?? run, "reviewer", packageReviewerTask({ requestId: run.reviewer!.requestId, text: masked, hidden,
      form: run.form, deadlines: run.deadlines, body }));
  }

  async function submitReview(context: ToolContext, input: unknown): Promise<ToolAnswer> {
    const read = readPackageReviewArguments(input);
    const id = requestIdOf(input);
    const found = id && own(id, "reviewer", context);
    if (!found) return { ok: false, text: read.ok ? unavailablePackageRequest : refusedArguments(read.error) };
    if (!read.ok) return refuse(found, "reviewer", refusedArguments(read.error));
    if (!found.packageId || !store.package(found.packageId)) return refuse(found, "reviewer", "Комплект недоступен в Ledger.");
    registryTransaction(deps.db, () => {
      for (const row of read.value.verdicts) store.putVerdict(found.packageId!, row);
      store.record("contract-actions", "contractAction.verdicts", { run: found.id, contract: found.contractId, kept: read.value.verdicts.length });
      finish(found, "done");
    });
    return { ok: true, text: `Принято вердиктов ${read.value.verdicts.length}.` };
  }

  async function threadSettled(threadId: string, outcome: "idle" | "failed", error: string | null) {
    const run = store.open().find(row => (row.status === "preparing" && row.drafter?.threadId === threadId && live(row.drafter))
      || (row.status === "reviewing" && row.reviewer?.threadId === threadId && live(row.reviewer)));
    if (!run) return;
    const why = outcome === "failed" ? `остановился с ошибкой${error ? `: ${error.slice(0, 120)}` : ""}` : "завершил работу";
    if (run.status === "preparing") finish(run, "failed", [`Тред составителя ${why}, не сдав комплект.`]);
    else finish(run, "done", [`Тред проверяющего ${why}, не сдав вердиктов: проверка не состоялась.`], { reviewMissing: true });
  }

  /** After a restart: a start without its thread goes back to the queue; a hand-over to the reviewer starts it again. */
  async function resumeInterrupted() {
    for (const run of store.open()) {
      const pending = run.status === "preparing" ? run.drafter : run.status === "reviewing" ? run.reviewer : null;
      if (!pending?.threadId || !deps.threadState || !live(pending)) continue;
      const state = await deps.threadState(pending.threadId).catch(() => "unknown" as const);
      if (state === "ended" || state === "failed") await threadSettled(pending.threadId, state === "failed" ? "failed" : "idle", null);
    }
    for (const run of store.open()) {
      if (run.status === "preparing" && !run.drafter?.threadId) {
        store.putRun({ ...run, status: "queued", drafter: null, startedAt: null });
        store.record("contract-actions", "contractAction.resume", { run: run.id, contract: run.contractId, step: "queued" });
      } else if (run.status === "reviewing" && !run.reviewer?.threadId) {
        const stored = run.packageId ? store.package(run.packageId) : null;
        const assessment = reviews.assessment(run.assessmentId);
        const text = assessment && reviews.text(assessment.sha256);
        if (!stored || !text || !run.drafter) {
          finish(run, "done", ["Перезапуск плагина прервал передачу комплекта проверяющему: проверка не состоялась."], { reviewMissing: true });
          continue;
        }
        const next: PackageRun = { ...run, reviewer: request(reviews.settings().reviewModel, await deps.agentProject().catch(() => null) ?? run.drafter.projectId) };
        store.putRun(next);
        store.record("contract-actions", "contractAction.resume", { run: run.id, contract: run.contractId, step: "reviewing" });
        await startReview(next, stored.body, text.masked, !assessment!.unmasked);
      }
    }
  }
  chain = chain.then(resumeInterrupted).then(pump).catch(() => undefined);

  return { enqueue, preview, schedule, shown, submitPackage, submitReview, threadSettled, tick: schedule, settled: () => chain };
}

export type ActionRunner = ReturnType<typeof createActionRunner>;
