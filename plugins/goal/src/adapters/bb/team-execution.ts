import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import type { Brief } from "../../core/brief";
import {
  reportedCommit,
  reusableStages,
  workerReport,
  type finalReport,
  type reviewerStep,
  type workerStep,
} from "../../core/team-handoff";
import type { BriefStore } from "./brief-store";
import type { BriefExecution } from "./execute-brief";
import { TeamDispatch } from "./team-dispatch";
import { TeamStore, type TeamAction } from "./team-store";

type WorkerInput = z.infer<typeof workerStep>;
type ReviewInput = z.infer<typeof reviewerStep>;
type Role = "worker" | "reviewer";

export class TeamExecution {
  private readonly rows: TeamStore;
  private readonly dispatch: TeamDispatch;
  private readonly recovering = new Set<string>();
  constructor(
    private bb: BbPluginApi,
    private briefs: BriefStore,
    private single: BriefExecution,
    private changed: (root: string) => void,
  ) {
    this.rows = new TeamStore(bb.storage.database());
    this.dispatch = new TeamDispatch(bb);
  }
  async restore() {
    this.rows.interrupt();
    await Promise.all(this.rows.queuedRuns().map(({ root, revision }) => this.drain(root, revision)));
  }
  activeRevision(root: string) {
    const revision = this.rows.latest(root);
    return revision && this.isActive(root, revision) && this.rows.view(root, revision)?.final !== "accepted"
      ? revision
      : null;
  }
  private isActive(root: string, revision: number) {
    return this.rows.latest(root) === revision && (this.single.latest(root) ?? 0) < revision;
  }
  private assertActive(root: string, revision: number) {
    if (!this.isActive(root, revision))
      throw new Error("Эта редакция не управляет командой. Откройте активный запуск.");
  }
  view(root: string, revision: number) {
    const run = this.rows.view(root, revision);
    return run && { ...run, active: this.isActive(root, revision) };
  }
  async start(root: string, revision: number) {
    const edition = this.briefs.read(root);
    if (!edition || edition.revision !== revision) throw new Error("Эта редакция устарела.");
    const { brief } = edition;
    if (!brief.team) throw new Error("Выберите командный режим в брифе.");
    if (!this.rows.view(root, revision)) {
      const base = await this.dispatch.preflight(root, brief.team);
      if (this.briefs.read(root)?.revision !== revision) throw new Error("Эта редакция устарела.");
      const previous = this.rows.latest(root);
      let reuse: { stage: number; sourceRevision: number }[] = [];
      if (
        previous &&
        previous < revision &&
        this.isActive(root, previous) &&
        this.rows.base(root, previous) === base
      ) {
        const previousBrief = this.briefs.read(root, previous)!.brief;
        const approved = this.rows
          .view(root, previous)!
          .stages.filter(
            (s) =>
              s.state === "approved" &&
              reportedCommit(this.rows.workerEvidence(root, previous, s.stage, s.attempt)),
          );
        reuse = reusableStages(previousBrief, brief, new Set(approved.map((s) => s.stage))).map((stage) => ({
          stage,
          sourceRevision: previous,
        }));
      }
      this.rows.start(root, revision, brief, reuse, base);
      this.changed(root);
    }
    await this.drain(root, revision);
  }

  private receipts(root: string, revision: number, stages: number[]) {
    const run = this.rows.view(root, revision)!;
    return stages.map((n) => {
      const stage = run.stages[n - 1]!;
      const worker = this.rows.workerEvidence(root, revision, n, stage.attempt);
      return { stage: n, name: stage.name, commit: reportedCommit(worker), checks: stage.evidence };
    });
  }
  private prompt(action: TeamAction, brief: Brief) {
    const { root, revision, stage, attempt, kind, evidence } = action;
    if (kind === "final") {
      const stages = this.rows.view(root, revision)!.stages;
      const commits = this.receipts(
        root,
        revision,
        stages.map((s) => s.stage),
      ).map(({ stage, name, commit }) => ({ stage, name, commit }));
      return [
        `Финальная приёмка Makosh Goal v${revision}. Все части проверены. Сверь active и final через goal_stage_progress для v${revision} до изменения кода.`,
        `Интегрируй перечисленные коммиты в ветку основного треда с сохранением их истории. Проверь итоговый diff, совместимость и критерии брифа, запусти общие тесты на объединённом результате. Передай goal_team_finish с полным SHA интеграции и итогами команд. При конфликте решения или недоступной проверке укажи escalated и конкретный вопрос. Отчёт отдельного этапа доступен через goal_stage_progress с его номером.`,
        JSON.stringify({ outcome: brief.outcome, criteria: brief.criteria, checks: brief.checks, commits }),
      ].join("\n");
    }
    if (kind === "escalate")
      return [
        `Makosh Goal v${revision}. Этап ${stage} ждёт решения. Ниже вопрос от дочернего треда. Покажи вопрос владельцу и дождись его ответа. После ответа вызови goal_team_resume с revision=${revision}, stage=${stage}, attempt=${attempt}.`,
        JSON.stringify({ question: evidence }),
      ].join("\n");
    const item = brief.stages[stage - 1]!;
    const instruction =
      kind === "worker"
        ? "Ты исполнитель одного этапа. Делай один проверяемый шаг за попытку в своей ветке. Перед началом зависимого этапа объедини перечисленные коммиты его предшественников с сохранением истории. Зафиксируй шаг в Git и передай goal_team_step со status=ready, полным SHA, веткой, кратким результатом и оставшейся работой. Если нужен ответ владельца, передай blocked и вопрос. Дождись ответа проверяющего."
        : "Ты проверяющий этого исполнителя. Проверь diff именно переданного SHA в его рабочем каталоге, запусти целевую проверку шага и общие тесты проекта. Передай goal_team_review с этим SHA, командами и фактическими результатами. next — шаг принят, остался следующий шаг этапа; approve — этап готов целиком; rework — конкретное исправление; escalate — вопрос владельцу. Оставь код исполнителю.";
    const context = {
      revision,
      stage,
      attempt,
      assignment: action.id,
      name: item.name,
      ...(action.target
        ? {}
        : {
            outcome: brief.outcome,
            scope: brief.scope,
            assumptions: brief.assumptions,
            criteria: brief.criteria,
            questions: brief.questions,
            checks: brief.checks,
            adrs: [...brief.adrs, ...item.adrs],
            dependencies: this.receipts(root, revision, item.dependsOn ?? []).map(
              ({ stage, name, commit }) => ({ stage, name, commit }),
            ),
          }),
      handoff: evidence,
    };
    return [instruction, "Далее данные задания и отчёт предыдущего шага.", JSON.stringify(context)].join(
      "\n",
    );
  }
  private async deliver(action: TeamAction, brief: Brief) {
    try {
      const { root, revision, kind, stage } = action;
      const prompt = `Makosh Goal · доставка ${action.id}\n${this.prompt(action, brief)}`;
      if (action.target) {
        await this.dispatch.send(action.target, prompt);
        this.rows.delivered(action.id);
      } else {
        if (kind !== "worker" && kind !== "reviewer") throw new Error("Не указан тред назначения.");
        const worker = this.rows.view(root, revision)!.stages[stage - 1]!.workerThreadId;
        const child = await this.dispatch.spawn(
          root,
          kind,
          stage,
          revision,
          brief.team![kind],
          action.id,
          prompt,
          worker ?? undefined,
          this.rows.base(root, revision) ?? undefined,
          () => this.assertActive(root, revision),
        );
        this.rows.delivered(action.id, child);
      }
    } catch (e) {
      this.rows.failed(action.id, e instanceof Error ? e.message : String(e));
    } finally {
      this.changed(action.root);
    }
  }
  private async drain(root: string, revision: number) {
    if (!this.isActive(root, revision)) return;
    const brief = this.briefs.read(root, revision)?.brief;
    if (!brief?.team) return;
    const deliveries: Promise<void>[] = [];
    // Claim synchronously; completions can start new independent deliveries.
    for (let action = this.rows.claim(root, revision); action; action = this.rows.claim(root, revision))
      deliveries.push(this.deliver(action, brief));
    await Promise.all(deliveries);
  }

  async recover(root: string, revision: number) {
    this.assertActive(root, revision);
    const key = JSON.stringify([root, revision]);
    if (this.recovering.has(key)) return;
    this.recovering.add(key);
    try {
      for (const action of this.rows.pendingRecovery(root, revision)) {
        const child = !action.target && (await this.dispatch.find(root, action.id));
        const sent = action.target && (await this.dispatch.hasDelivery(action.target, action.id));
        this.assertActive(root, revision);
        if (child) this.rows.delivered(action.id, child);
        else if (sent) this.rows.delivered(action.id);
        else this.rows.retry(action.id);
      }
    } finally {
      this.recovering.delete(key);
      await this.drain(root, revision);
      this.changed(root);
    }
  }

  private async owner(input: WorkerInput | ReviewInput, child: string, role: Role) {
    const action = this.rows.byAction(input.assignment);
    if (!action || action.kind !== role || action.revision !== input.revision || action.stage !== input.stage)
      throw new Error("Назначение отсутствует или относится к другой работе.");
    const root = action.root;
    this.assertActive(root, action.revision);
    if (!this.rows.assignment(child) && !action.target) {
      // The child's first tool call may reach the plugin before spawn() resolves.
      const thread = await this.bb.sdk.threads.get({ threadId: child });
      if (thread.parentThreadId !== root || thread.originPluginId !== this.bb.pluginId)
        throw new Error("Чужой тред.");
      const metadata = await this.bb.sdk.threads.getPluginMetadata({ threadId: child });
      if (metadata.assignment !== action.id) throw new Error("Чужое назначение.");
      this.assertActive(root, action.revision);
      this.rows.delivered(action.id, child);
    }
    const identity = this.rows.assignment(child);
    if (
      !identity ||
      identity.role !== role ||
      identity.root !== root ||
      identity.revision !== input.revision ||
      identity.stage !== input.stage
    )
      throw new Error("Отчёт принимает только назначенная пара.");
    return root;
  }
  async step(input: WorkerInput, child: string) {
    const root = await this.owner(input, child, "worker");
    const { revision, stage, attempt } = input;
    this.assertActive(root, revision);
    if (input.status === "blocked")
      this.rows.workerBlocked(root, revision, stage, attempt, child, input.evidence);
    else {
      if (!input.commit || !input.branch) throw new Error("Не указан коммит или ветка.");
      const result = workerReport(input.commit, input.branch, input.evidence);
      if (this.rows.workerEvidence(root, revision, stage, attempt) !== result) {
        const deps = this.briefs.read(root, revision)!.brief.stages[stage - 1]!.dependsOn ?? [];
        const required = this.receipts(root, revision, deps).map((r) => {
          if (!r.commit) throw new Error("У предшествующего этапа отсутствует проверенный коммит.");
          return r.commit;
        });
        const base = this.rows.base(root, revision);
        if (base) required.push(base);
        await this.dispatch.verifyIntegration(child, input.commit, [...new Set(required)]);
        this.assertActive(root, revision);
      }
      this.rows.submit(root, revision, stage, attempt, child, result);
    }
    this.changed(root);
    await this.drain(root, revision);
  }
  async review(input: ReviewInput, child: string) {
    const root = await this.owner(input, child, "reviewer");
    const { revision, stage, attempt, verdict, commit, evidence } = input;
    this.assertActive(root, revision);
    if (reportedCommit(this.rows.workerEvidence(root, revision, stage, attempt)) !== commit)
      throw new Error("SHA ревью отличается от коммита исполнителя.");
    const history = this.rows.history(root, revision, stage);
    const repeatedStep =
      verdict === "next" &&
      history.some(
        (row) => row.attempt < attempt && row.verdict === "next" && reportedCommit(row.worker) === commit,
      );
    const decision = repeatedStep ? "escalate" : verdict;
    const detail = repeatedStep ? "Тот же коммит снова предложен как следующий шаг. " + evidence : evidence;
    if (
      !history.some(
        (row) => row.attempt === attempt && row.verdict === decision && row.reviewer === detail,
      ) &&
      (decision === "approve" || decision === "next")
    ) {
      await this.dispatch.verifyArtifact(child, commit);
      this.assertActive(root, revision);
    }
    this.rows.review(root, revision, stage, attempt, child, decision, detail);
    this.changed(root);
    await this.drain(root, revision);
  }
  async resume(root: string, revision: number, stage: number, attempt: number, answer: string) {
    this.assertActive(root, revision);
    this.rows.resume(root, revision, stage, answer, attempt);
    this.changed(root);
    await this.drain(root, revision);
  }
  history(root: string, revision: number, stage: number) {
    if (!this.rows.view(root, revision)?.stages[stage - 1]) throw new Error("Этап отсутствует.");
    return this.rows.history(root, revision, stage);
  }
  async finish(root: string, input: z.infer<typeof finalReport>) {
    const { revision, verdict, evidence } = input;
    this.assertActive(root, revision);
    const run = this.rows.view(root, revision)!;
    const result = input.verdict === "accepted" ? `Git ${input.commit}\n${evidence}` : evidence;
    if (run.final === verdict && run.evidence === result) return;
    if (run.final !== "ready" && run.final !== "escalated")
      throw new Error("Этапы ещё не готовы к приёмке или результат уже принят.");
    if (input.verdict === "accepted") {
      if (!input.commit) throw new Error("Не указан коммит интеграции.");
      const commits = this.receipts(
        root,
        revision,
        run.stages.map((s) => s.stage),
      ).map(({ commit }) => {
        if (!commit) throw new Error("Отсутствует проверенный коммит этапа.");
        return commit;
      });
      await this.dispatch.verifyIntegration(root, input.commit, commits);
      this.assertActive(root, revision);
    }
    this.rows.finish(root, revision, verdict, result);
    this.changed(root);
  }
}
