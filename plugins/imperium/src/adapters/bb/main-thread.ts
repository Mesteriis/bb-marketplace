import type { SqlReader } from "../../core/storage/sql-port.ts";
import { introductionBindingId, introductionBindingLost, readIntroductionOptions } from "../../core/storage/pipeline-introduction.ts";
import { damagedChange } from "../../core/storage/applied-pipeline-change.ts";
// Главный тред заявки: заводится до первого пуска в своей копии от ветки заявки и тем же вызовом останавливается — он не
// работает, пока владелец ему не напишет. Задачи за ним нет и в пределы исполнителей он не входит. Здесь решается по
// ответам BB: закрыл ли его владелец, есть ли уже свой, нужен ли новый и стоит ли он; пуск и повтор остановки уходят через
// очередь выдачи, исход пишет ядро.
import { threadTitle } from "../../core/orchestration/dispatch/assignment-brief.ts";
import { storedPermissionMode } from "../../core/application/team/team-limits.ts";
import type { DriverPorts } from "../../core/orchestration/pipeline/driver.ts";
import {
  adoptMainThread, mainThreadModel, closeMainThread, mainChildren, mainStragglers, mainThreadDue, mainThreadMessage,
  mainThreadRequested, mainThreadRetired, mainThreadUnanswered, mainThreadUncertain, requeueStragglers, requestMainThread, retireMainThread, silenced,
  silencing, stopFirstTurn, type Child,
} from "../../core/orchestration/pipeline/main-thread.ts";
import type { RequeueDeps } from "../../core/orchestration/pipeline/requeue.ts";
import { readRunPairs } from "../../core/orchestration/pipeline/roles.ts";
import { readRun, touchRun } from "../../core/orchestration/pipeline/store.ts";
import { pinSchemeRunBase } from "../../core/orchestration/pipeline/scheme-check.ts";
import type { ModelRef } from "../../core/orchestration/pipeline/types.ts";
import type { SpawnMainRequest, ThreadSnapshot } from "../../core/ports/index.ts";
import type { RequestBranchPort } from "../../core/ports/request-branch.ts";
import { noteMainWait, type MainPreparationWait } from "../../core/storage/main-thread-wait.ts";
import { readMeta } from "../../core/storage/meta.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import type { Tx } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { threadRemoved } from "./pipeline-thread-reads.ts";
import { createThreadsAdapter, ownerWrote } from "./threads.ts";

const PREPARATION_RETRY_MS = 5_000;

export interface MainThreadPorts extends RequeueDeps {
  machine: DriverPorts["machine"];
  readonly branch: Pick<RequestBranchPort, "open">;
  retryIn(ms: number): void;
  stopped(): boolean;
}

interface Request {
  readonly project: string;
  readonly bbProject: string;
  readonly title: string;
  readonly text: string;
  readonly prompt: string | null;
}

/** Где заводить: машина проекта и уже открытая ветка заявки. */
interface Place {
  readonly hostId: string;
  readonly branch: string;
}

/** Режим из настроек владельца. Негодное сохранённое значение доступа не расширяет. */
function ownerMode(tx: Tx): string {
  const { value, valid } = storedPermissionMode(tx);
  return valid ? value : "accept-edits";
}

const REQUEST = "SELECT c.project_id AS project, b.bb_project_id AS bbProject, c.title AS title, COALESCE(c.goal, '') AS text, r.prompt AS prompt " +
  "FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id JOIN project_binding b ON b.project_id = c.project_id AND b.node_id = ? AND b.state = 'active' WHERE c.id = ? AND (? IS NULL OR (b.id = ? AND b.ref_state = 'ok'))";

export function mainThreads(context: TransportsContext, ports: MainThreadPorts) {
  const { bb, nodeId, clock } = context;
  const { uow } = context.storage;
  const removed = threadRemoved(bb);

  function projectFor(reader: SqlReader, campaignId: string) {
    const binding = introductionBindingId(reader, campaignId);
    if (binding === null) return undefined;
    return reader.get<Request>(REQUEST, [nodeId, campaignId, binding ?? null, binding ?? null]);
  }

  function write(update: (tx: Tx) => void): void {
    if (!ports.stopped()) uow.run(update);
  }

  function recordWait(campaignId: string, main: string | null, wait: string | null): void {
    write((tx) => {
      if (readRun(tx, campaignId)?.main_thread !== main) return;
      if (noteMainWait(tx, campaignId, wait, clock.now())) touchRun(tx, campaignId);
    });
  }

  /** Живые свои главные этой заявки; `undefined` — список не прочитан. */
  async function own(campaignId: string, bbProject: string): Promise<ThreadSnapshot[] | undefined> {
    const listed = await createThreadsAdapter(bb.sdk).listThreads({ projectId: bbProject, originPluginId: bb.pluginId });
    if (ports.stopped() || !listed.ok) return undefined;
    return listed.value.filter((thread) => thread.imperium.state === "main" && thread.imperium.runId === campaignId
      && thread.archivedAt === null && thread.deletedAt === null && !uow.read((reader) => mainThreadRetired(reader, thread.id)));
  }

  const bornAt = async (threadId: string): Promise<number | undefined> =>
    bb.sdk.threads.get({ threadId }).then((thread) => thread.createdAt, () => undefined);

  const retire = (tx: Tx, campaignId: string, ids: readonly string[]): void =>
    ids.forEach((id) => retireMainThread(tx, { nodeId, now: clock.now() }, campaignId, id));

  function unreadList(running: boolean): MainPreparationWait {
    if (running && !ports.stopped()) ports.retryIn(PREPARATION_RETRY_MS);
    return "thread_list_unavailable";
  }

  /** Записи нет: остаётся старший, прочие уходят в архив. Пока не известен возраст всех тредов, выбор откладывается. */
  async function keepOldest(campaignId: string, found: readonly ThreadSnapshot[], running: boolean): Promise<MainPreparationWait | undefined> {
    const born = await Promise.all(found.map(async ({ id }) => ({ id, at: found.length > 1 ? await bornAt(id) : 0 })));
    if (born.some(({ at }) => at === undefined)) return unreadList(running);
    const [kept, ...extra] = born.sort((a, b) => a.at! - b.at!);
    write((tx) => {
      if (readRun(tx, campaignId)?.main_thread !== null) return;
      adoptMainThread(tx, { now: clock.now() }, campaignId, kept!.id);
      retire(tx, campaignId, extra.map(({ id }) => id));
    });
  }

  /** Записанный тред остаётся всегда; незаписанный второй — от пуска с неизвестным исходом — убирается. */
  async function dedupe(campaignId: string, bbProject: string, recorded: string): Promise<void> {
    if (!uow.read((reader) => mainThreadUncertain(reader, campaignId, clock.now()))) return;
    const found = await own(campaignId, bbProject);
    // Пока читался список, запись могла смениться: тогда разбираться на следующем такте.
    if (found === undefined) return;
    write((tx) => {
      if (readRun(tx, campaignId)?.main_thread === recorded) retire(tx, campaignId, found.map(({ id }) => id).filter((id) => id !== recorded));
    });
  }

  function spawnRequest(tx: Tx, campaignId: string, request: Request, model: ModelRef, at: Place): SpawnMainRequest | undefined {
    const meta = readMeta(tx);
    if (!meta.ok || meta.value === null) return undefined;
    const clean = (text: string): string => cleanerOf(tx)?.text(text) ?? text;
    return {
      projectId: request.bbProject, providerId: model.provider_id, model: model.model_id,
      // Режима «только чтение» BB не даёт: даже в самом строгом правки и Bash в своей копии идут без вопроса. От работы
      // тред удерживает не режим, а остановка сразу после пуска.
      permissionMode: ownerMode(tx),
      environment: { type: "host", hostId: at.hostId, workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: at.branch } } },
      title: threadTitle(clean(request.title)), prompt: clean(mainThreadMessage(request.title, request.text, request.prompt)), stopAtOnce: true,
      metadata: { kind: "main", clusterId: meta.value.clusterId ?? meta.value.instanceUuid, runId: campaignId },
    };
  }

  /** Ветка заявки должна быть к пуску; не открылась — тред подождёт следующего такта. */
  async function placeOf(campaignId: string, project: string): Promise<Place | undefined> {
    const at = await ports.machine(project, campaignId);
    if (ports.stopped() || at === undefined || "refused" in at) return undefined;
    if (uow.read(reader => introductionBindingLost(reader, campaignId))) return undefined;
    const introduction = uow.read(reader => readIntroductionOptions(reader, campaignId)?.commit);
    const opened = await ports.branch.open({ hostId: at.hostId, repository: at.repository, request: campaignId }, introduction ?? at.head);
    if (!opened.ok) return undefined;
    if (opened.value.created && introduction === undefined) write(tx => pinSchemeRunBase(tx, campaignId, opened.value.head, clock.now()));
    return { hostId: at.hostId, branch: opened.value.branch };
  }

  async function create(campaignId: string, request: Request): Promise<MainPreparationWait | undefined> {
    const model = uow.read((reader) => mainThreadModel(readRunPairs(reader, campaignId)));
    if (model === undefined) return;
    const at = await placeOf(campaignId, request.project);
    if (ports.stopped()) return;
    if (at === undefined) {
      ports.retryIn(PREPARATION_RETRY_MS);
      return "branch_unavailable";
    }
    write((tx) => {
      // Пока открывалась ветка, тред мог появиться, а заявка — перейти в другое состояние.
      const run = readRun(tx, campaignId);
      const due = run?.state === "running" && run.main_thread === null && !damagedChange(tx, campaignId) && mainThreadDue(tx, campaignId, clock.now());
      const pinned = introductionBindingId(tx, campaignId);
      const current = pinned === undefined || projectFor(tx, campaignId)?.bbProject === request.bbProject;
      const made = due && current ? spawnRequest(tx, campaignId, request, model, at) : undefined;
      if (made !== undefined) requestMainThread(tx, { nodeId, now: clock.now(), id: ports.newId() }, campaignId, made);
    });
  }

  /** Свой уже созданный записывается; новый нужен только идущей заявке после пустого поиска. */
  async function establish(campaignId: string, request: Request, running: boolean): Promise<MainPreparationWait | undefined> {
    if (ports.stopped()) return;
    if (running && uow.read((reader) => mainThreadRequested(reader, campaignId))) return;
    const found = await own(campaignId, request.bbProject);
    if (ports.stopped()) return;
    if (found === undefined) return unreadList(running);
    if (found.length > 0) return keepOldest(campaignId, found, running);
    if (running && uow.read((reader) => mainThreadDue(reader, campaignId, clock.now()))) return create(campaignId, request);
  }

  /** Те из детей, чьих тредов по явному ответу BB больше нет. */
  async function goneOf(children: readonly Child[]): Promise<Child[]> {
    const gone = await Promise.all(children.map(async ({ thread }) => (await removed(thread)) === true));
    return children.filter((_, index) => gone[index]);
  }

  /** Главный закрыт: удалён или в архиве — только по явному ответу BB. */
  async function closed(campaignId: string): Promise<void> {
    const lost = await goneOf(uow.read((reader) => mainChildren(reader, campaignId)));
    write((tx) => closeMainThread(tx, ports, campaignId, lost));
  }

  /** Дети, которых BB убрал уже после главного. */
  async function stragglers(campaignId: string): Promise<void> {
    const lost = await goneOf(uow.read((reader) => mainStragglers(reader, campaignId, clock.now())));
    if (lost.length > 0) write((tx) => requeueStragglers(tx, ports, campaignId, lost));
  }

  /**
   * Что с первым ходом: `stop` — тред работает; `done` — стоит или владелец уже пишет в него сам (его ход не гасится);
   * `wait` — BB ещё не отправил сообщение либо останавливает тред.
   */
  async function firstTurn(threadId: string): Promise<"stop" | "done" | "wait"> {
    if (await ownerWrote(bb.sdk, threadId)) return "done";
    const { status } = await bb.sdk.threads.get({ threadId });
    if (status === "starting" || status === "active") return "stop";
    return status === "idle" || status === "error" ? "done" : "wait";
  }

  /** Повторяет остановку, пока статус треда её не подтвердил. Проход будят и события самого треда (`thread.active`). */
  async function silence(campaignId: string): Promise<void> {
    if (ports.stopped()) return;
    const threadId = uow.read((reader) => silencing(reader, campaignId));
    if (threadId === undefined) return;
    // Не прочиталось — в этот раз ничего не останавливается.
    const next = await firstTurn(threadId).catch(() => "wait" as const);
    write((tx) => {
      if (next === "done") silenced(tx, campaignId);
      else if (next === "stop" && silencing(tx, campaignId) === threadId) stopFirstTurn(tx, { nodeId, now: clock.now() }, campaignId, threadId);
    });
  }

  /** Только поиск и остановка первого хода: закрытые заявки новых работ не получают. */
  async function recover(campaignId: string): Promise<void> {
    if (ports.stopped()) return;
    const request = uow.read((reader) => {
      if (readRun(reader, campaignId)?.main_thread !== null || !mainThreadUnanswered(reader, campaignId)) return undefined;
      return projectFor(reader, campaignId);
    });
    if (request !== undefined) await establish(campaignId, request, false);
    await silence(campaignId);
  }

  async function prepare(campaignId: string, main: string | null, readable: boolean): Promise<boolean> {
    await silence(campaignId);
    if (ports.stopped()) return true;
    const request = uow.read((reader) => projectFor(reader, campaignId));
    if (request === undefined) return true;
    if (main === null) {
      const wait = await establish(campaignId, request, true);
      recordWait(campaignId, null, wait ?? null);
    } else if (readable) await dedupe(campaignId, request.bbProject, main);
    return main === null;
  }

  /** Известный главный удерживает пуск только при подтверждённом закрытии. */
  async function tick(campaignId: string): Promise<boolean> {
    if (ports.stopped()) return true;
    await stragglers(campaignId);
    if (ports.stopped()) return true;
    const run = uow.read((reader) => readRun(reader, campaignId));
    if (run === undefined) return true;
    const main = run.main_thread;
    const gone = main === null ? undefined : await removed(main);
    if (ports.stopped()) return true;
    if (main !== null) recordWait(campaignId, main, null);
    if (gone === true) {
      await closed(campaignId);
      return true;
    }
    if (run.state === "running") return prepare(campaignId, main, gone === false);
    await recover(campaignId);
    return gone !== false;
  }
  return { tick, recover };
}
