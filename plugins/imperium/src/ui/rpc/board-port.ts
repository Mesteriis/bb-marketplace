// P4-04b: порт доски поверх RPC панели (`view.board`). То, что порты доски и действий знают друг о друге, — здесь же:
// ревизии последнего снимка (подпись не уходит по устаревшей, D805), свой узел и задачи с несохранённым host.
import type { BoardView } from "../../core/application/view/board-read.ts";
import type { BoardNotice, BoardPort, BoardSnapshot, ProjectWork, WorkFeed } from "../ports.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

/** Запись названия объекта, прочитанного панелью. */
export type Named = (id: string, name: string) => void;

export interface BoardShared {
  /** `view.board`: одновременные чтения — один запрос; начатое до команды не запоминается. */
  view(rpc: PanelRpc): Promise<BoardView>;
  /** Команда прошла: начатое раньше чтение новым вызовам не отдаётся. */
  stale(): void;
  /** Ревизия задачи в последнем снимке; `undefined` — задачи в нём нет. */
  revOf(taskId: string): number | undefined;
  /** Названия прочитанных панелью объектов по идентификатору: окно фразы называет ими, над чем команда. */
  readonly named: Named;
  nameOf(id: string, field: "project"): string | undefined;
  nameOf(id: string): string | undefined;
  remember(view: BoardView): void;
  /** Каждый принятый снимок доски (D1136). */
  onView(listener: (view: BoardView) => void): void;
  setHostLost(taskId: string, lost: boolean): void;
  hostLost(taskId: string): boolean;
  readonly work: WorkFeed;
}

export function createBoardShared(): BoardShared {
  const revs = new Map<string, number>();
  const projects = new Map<string, string>();
  const names = new Map<string, string>();
  const named = (id: string, name: string): void => void names.set(id, name);
  const lost = new Set<string>();
  const listeners = new Set<() => void>();
  const views: ((view: BoardView) => void)[] = [];
  let work: readonly ProjectWork[] | undefined;
  let pending: Promise<BoardView> | undefined;
  // Растёт с каждой командой: начатое раньше чтение, когда бы ни пришло, не откатывает ревизии и счётчики.
  let generation = 0;
  const remember = (view: BoardView): void => {
    revs.clear();
    projects.clear();
    for (const node of view.nodes ?? []) if (node.name !== null) named(node.nodeId, node.name);
    for (const task of view.tasks) {
      revs.set(task.taskId, task.rev);
      named(task.taskId, task.title);
      if (task.project) projects.set(task.taskId, task.project.name);
      if (task.campaign !== undefined) named(task.campaign.id, task.campaign.title);
    }
    work = view.projects;
    for (const listener of [...listeners]) listener();
    for (const listener of views) listener(view);
  };
  return {
    view(rpc) {
      if (pending !== undefined) return pending;
      const startedAt = generation;
      const mine = read<BoardView>(rpc, "view.board").then((view) => {
        if (startedAt === generation) remember(view);
        return view;
      });
      pending = mine;
      const settled = () => {
        if (pending === mine) pending = undefined;
      };
      mine.then(settled, settled);
      return mine;
    },
    stale() {
      pending = undefined;
      generation += 1;
    },
    revOf: (taskId) => revs.get(taskId),
    named,
    nameOf: (id: string, field?: "project") => field === "project" ? projects.get(id) : names.get(id),
    remember,
    onView: (listener) => void views.push(listener),
    setHostLost: (taskId, on) => void (on ? lost.add(taskId) : lost.delete(taskId)),
    hostLost: (taskId) => lost.has(taskId),
    work: {
      get: () => work,
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
}

const dateOf = (at: number | null): Date | null => (at === null ? null : new Date(at));

const noticeOf = ({ corrupt, totals }: BoardView): BoardNotice =>
  ({ corruptTasks: corrupt.tasks, corruptEvents: corrupt.events, totalTasks: totals.tasks.truncated ? totals.tasks.total : null });

/** `view.nodes` — узлы попыток; свой узел добавляется и без них: окну назначения есть чем его назвать. */
export function nodesOf({ nodes, localNode }: BoardView): BoardSnapshot["nodes"] {
  const own = localNode === null || nodes.some((node) => node.nodeId === localNode.nodeId) ? [] : [{ ...localNode, name: null, local: true }];
  return [...nodes, ...own].map((node) => ({ ...node, confirmedAt: dateOf(node.confirmedAt) }));
}

function snapshotOf(view: BoardView, shared: BoardShared): BoardSnapshot {
  return {
    nodes: nodesOf(view),
    tasks: view.tasks.map((task) => ({
      ...task,
      lastEvent: task.lastEvent === null ? null : { action: task.lastEvent.action, at: new Date(task.lastEvent.at) },
      ...(shared.hostLost(task.taskId) ? { hostLost: true } : {}),
    })),
    notice: noticeOf(view),
  };
}

export function boardPort(rpc: PanelRpc, shared: BoardShared): BoardPort {
  return {
    async load() {
      return snapshotOf(await shared.view(rpc), shared);
    },
    work: shared.work,
  };
}
