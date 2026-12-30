// P4-01c, T1558: владелец панели — один на окно. Здесь то, что видят и шапка, и тело панели (BB монтирует их отдельными
// деревьями React): вопрос перед командой, ожидание окна Mac и сообщение. Фраза проходит только от поля к выводу ключа и
// не сохраняется; сессий нет — фраза на каждую команду, которую сервер спрашивает.
import type { OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import type { OwnerSessionPort, PresenceReason } from "../ports.ts";
import type { NameOf } from "./command-words.ts";
import { proveByPhrase, type OwnerRefusal, type Proved } from "./confirm-proof.ts";
import { serverDeadline } from "./server-deadline.ts";
import type { SignedCommand } from "./sign-approval.ts";

export type OwnerNotice =
  /** Состояние изменилось, пока владелец подтверждал (D805). */
  | { readonly kind: "stale" }
  | { readonly kind: "refused"; readonly code: Exclude<OwnerRefusal, "cancelled" | "changed"> | "owner_locked" }
  /** Окно Mac не показать: `reason` — почему, если сервер это назвал. */
  | { readonly kind: "presence"; readonly reason: PresenceReason | undefined }
  /** Окно Mac занято другим запросом (D1220): `asking` — о чём оно спрашивает. */
  | { readonly kind: "busy"; readonly asking: string };

/** Команда, о которой идёт вопрос, и названия объектов, чтобы окно назвало их словами. */
export interface Asked {
  readonly command: SignedCommand;
  readonly nameOf: NameOf | undefined;
}

export type ReportState = "same" | "changed" | "unread";
export type Retry = { reason: "unread" } | { reason: "owner_locked"; until: number }
  | { reason: "confirmation_declined" | "presence_failed" | "confirmation_busy"; asking: string };

export interface Question extends Asked {
  readonly retry?: Retry | undefined;
  /** Различает вопросы, идущие подряд. */
  readonly id: number;
  /** `phrase` — поле фразы; `confirm` — только «Подтвердить». */
  readonly kind: "phrase" | "confirm" | "retry" | "checking";
  /** Прошлая фраза не подошла. */
  readonly wrong: boolean;
}

export interface DeskState {
  readonly asking: Question | null;
  /** Команда, ждущая ответа окна Mac. */
  readonly waiting: Asked | null;
  readonly notice: OwnerNotice | null;
}

/** Под каким `command_id` команда уходит на самом деле — см. `command-sender.ts`. */
export interface Wire {
  readonly id: string;
}

/** Что окно узнало до отправки: с доказательством или без него. */
export type Cleared = { readonly ok: true; readonly proof?: OwnerProof } | { readonly ok: false; readonly code: OwnerRefusal };

export interface OwnerDesk {
  state(): DeskState;
  subscribe(listener: () => void): () => void;
  /** Панель смонтирована. Возвращённая функция — размонтирована: вопросы отменяются. */
  connect(port: OwnerSessionPort): () => void;
  /** Спросить фразу и подписать команду. `wrong` — прошлая не подошла. */
  prove(asked: Asked, wrong?: boolean): Promise<Proved>;
  /** Нажатие рассчитывало на окно: приёмка — фраза, прочее необратимое — «Подтвердить» (D1193, D1219). */
  guard(asked: Asked): Promise<Cleared>;
  /** Режим мог сменить другой клиент: перечитать перед приёмкой. Без ответа остаётся прежний. */
  reread(): Promise<void>;
  /** Пока `run` идёт, окно говорит: подтвердите на Mac. */
  waiting<T>(asked: Asked, run: () => Promise<T>): Promise<T>;
  /** Почему окно Mac не показать. */
  unavailable(): Promise<void>;
  checking(about: Asked, read: (signal: AbortSignal) => Promise<ReportState>): Promise<ReportState | "cancelled">;
  retry(about: Asked, problem: Retry): Promise<boolean>;
  hideWaiting(): void;
  waitingFor(taskId: string): boolean;
  reopen(taskId: string): void;
  /** Ответ только на показанный вопрос. null означает отмену. */
  answer(id: number, value: string | null): void;
  tell(notice: OwnerNotice | null): void;
  readonly wires: Map<string, Wire>;
  /** Отправки, ещё не получившие исход, по `command_id` формы — см. `command-sender.ts`. */
  readonly inflight: Map<string, Promise<unknown>>;
  /** Растёт с каждым монтажом и размонтированием панели. */
  epoch(): number;
}

const IDLE: DeskState = { asking: null, waiting: null, notice: null };
const CANCELLED = { ok: false, code: "cancelled" } as const;

export function createOwnerDesk(): OwnerDesk {
  let state = IDLE;
  let port: OwnerSessionPort | null = null;
  let questions: (Question & { readonly resolve: (value: string | null) => void })[] = [];
  /** Команды, ждущие окна Mac: показана первая, ответ одной не гасит остальные. */
  let waits: Asked[] = [];
  const hidden = new Set<Asked>();
  const visible = () => waits.find(item => !hidden.has(item)) ?? null;
  let asked = 0;
  let mounts = 0;
  const listeners = new Set<() => void>();

  const set = (patch: Partial<DeskState>) => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const ask = (kind: Question["kind"], about: Asked, wrong: boolean, retry?: Retry) => new Promise<string | null>((resolve) => {
    questions.push({ ...about, kind, wrong, retry, id: ++asked, resolve });
    set({ asking: questions[0]! });
  });
  const dismiss = () => {
    const open = questions;
    questions = [];
    hidden.clear();
    for (const question of open) question.resolve(null);
  };

  /** Фраза — из окна, ключ и остальное — из ответа сервера, спрошенного после неё. */
  async function prove(about: Asked, wrong = false): Promise<Proved> {
    const mine = port;
    if (mine === null) return CANCELLED;
    const phrase = await ask("phrase", about, wrong);
    if (phrase === null || port !== mine) return CANCELLED;
    try {
      const proved = await proveByPhrase(await mine.context(), phrase, about.command);
      // Панель сменилась, пока выводился ключ: подпись прежней не отдаётся.
      if (port !== mine) return CANCELLED;
      if (!proved.ok && proved.code !== "changed" && proved.code !== "cancelled") set({ notice: { kind: "refused", code: proved.code } });
      return proved;
    } catch {
      // Причина не выводится и не пишется: в ней могли бы оказаться данные подписи.
      set({ notice: { kind: "refused", code: "unreachable" } });
      return { ok: false, code: "unreachable" };
    }
  }

  /** Окно ждало фразу: прежде спрашивается, ждёт ли её сервер. */
  async function guardPhrase(about: Asked): Promise<Cleared> {
    const answer = await port?.context().catch(() => undefined);
    if (answer === undefined) return { ok: false, code: port === null ? "cancelled" : "unreachable" };
    return (answer as { confirm?: unknown }).confirm === "phrase" ? prove(about) : { ok: false, code: "changed" };
  }

  return {
    wires: new Map(),
    inflight: new Map(),
    epoch: () => mounts,
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    connect(next) {
      mounts += 1;
      dismiss();
      port = next;
      set({ ...IDLE, waiting: visible() });
      return () => {
        mounts += 1;
        if (port !== next) return;
        port = null;
        dismiss();
        set(IDLE);
      };
    },
    prove,
    async guard(about) {
      if (about.command.name === "task.accept") return guardPhrase(about);
      return (await ask("confirm", about, false)) === null ? CANCELLED : { ok: true };
    },
    async reread() {
      await port?.context().catch(() => undefined);
    },
    checking(about, read) {
      // Закрытие и уход завершают ожидание сразу. Запоздалое чтение не открывает другую форму.
      return new Promise(resolve => {
        const controller = new AbortController();
        const id = ++asked;
        const cancel = () => {
          controller.abort();
          resolve("cancelled");
        };
        questions.push({ ...about, id, kind: "checking", wrong: false, resolve: cancel });
        set({ asking: questions[0]! });
        const finish = (result: ReportState) => {
          const index = questions.findIndex(item => item.id === id);
          if (index < 0) return;
          questions.splice(index, 1);
          if (index === 0) set({ asking: questions[0] ?? null });
          resolve(result);
        };
        Promise.resolve().then(() => read(controller.signal)).then(finish, () => finish("unread"));
      });
    },
    async retry(about, problem) {
      const mine = port;
      if (!mine) return false;
      if (problem.reason === "owner_locked") {
        const until = await serverDeadline(mine, problem.until);
        if (mine !== port || until === undefined) return false;
        problem = { reason: "owner_locked", until };
      }
      return (await ask("retry", about, false, problem)) !== null && mine === port;
    },
    hideWaiting() {
      if (state.waiting) hidden.add(state.waiting);
      set({ waiting: visible() });
    },
    waitingFor: taskId => waits.some(wait => wait.command.scope.task === taskId),
    reopen(taskId) {
      const item = waits.find(wait => wait.command.scope.task === taskId);
      if (item) { hidden.delete(item); set({ waiting: item }); }
    },
    async waiting(about, run) {
      waits.push(about);
      set({ waiting: visible() });
      try {
        return await run();
      } finally {
        waits = waits.filter(wait => wait !== about);
        hidden.delete(about);
        set({ waiting: visible() });
      }
    },
    async unavailable() {
      const reason = await port?.presence().catch(() => undefined);
      set({ notice: { kind: "presence", reason } });
    },
    answer(id, value) {
      if (questions[0]?.id !== id) return;
      const question = questions.shift();
      set({ asking: questions[0] ?? null });
      question?.resolve(value);
    },
    tell: (notice) => set({ notice }),
  };
}

export const ownerDesk = createOwnerDesk();
