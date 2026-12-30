// D1136: пока сервер называет попытку в пути (`inFlight` доски), окно перечитывает само: через 2, 3, 5 секунд, дальше раз
// в 5, не дольше 2 минут на одно состояние одной попытки. Скрытое окно не читает и срока не расходует. Нажатие тут ни при
// чём: всё решает прочитанное, поэтому после перезагрузки страницы работает так же. Других периодических чтений нет.
// Закрытая панель срока не расходует (D1147): чтение, которое никто не подхватил, останавливает счёт до следующего снимка.
import type { VisibilityPort } from "../ports.ts";

const STEPS_MS = [2_000, 3_000, 5_000];
const LIMIT_MS = 120_000;

interface Seen {
  readonly taskId: string;
  readonly attempt: { readonly attemptNo: number; readonly executionState: string; readonly inFlight?: boolean } | null;
}

interface Waiting {
  readonly taskId: string;
  /** Сколько видимого времени это состояние уже ждали. */
  spent: number;
}

/** Начатые чтения панели и идущие сейчас. */
interface Heard {
  started(): number;
  state(): { readonly pending: number };
}

export interface OutcomeWatch {
  /** Новый прочитанный снимок доски. */
  see(tasks: readonly Seen[]): void;
  /** Задачи, чей исход не пришёл за отведённое время. */
  readonly late: { get(): ReadonlySet<string>; subscribe(listener: () => void): () => void };
}

/** Ждущие по прочитанному: знакомое состояние той же попытки сохраняет свой счёт. */
function waitingOf(tasks: readonly Seen[], before: ReadonlyMap<string, Waiting>): Map<string, Waiting> {
  const next = new Map<string, Waiting>();
  for (const { taskId, attempt } of tasks) {
    if (attempt?.inFlight !== true) continue;
    const key = JSON.stringify([taskId, attempt.attemptNo, attempt.executionState]);
    next.set(key, before.get(key) ?? { taskId, spent: 0 });
  }
  return next;
}

/** `read` — перечитать; `false` — не начал: идёт чужое перечитывание. */
export function createOutcomeWatch(read: () => boolean, visibility: VisibilityPort | undefined, reads: Heard): OutcomeWatch {
  let waiting = new Map<string, Waiting>();
  let late: ReadonlySet<string> = new Set();
  let step = 0;
  /** Состояние сменилось: ещё одно чтение, чтобы и те области, что читали раньше доски, увидели новое. */
  let align = false;
  /** Сколько чтений было начато к прошлому нашему: столько и осталось — панели нет. Пропущенное судить не по чему (D1152). */
  let asked: number | undefined;
  const unheard = (): boolean => asked === reads.started() && reads.state().pending === 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const open = (): Waiting[] => [...waiting.values()].filter((one) => one.spent < LIMIT_MS);

  function tell(): void {
    const next = [...waiting.values()].filter((one) => one.spent >= LIMIT_MS).map((one) => one.taskId);
    if (next.length === late.size && next.every((id) => late.has(id))) return;
    late = new Set(next);
    for (const listener of [...listeners]) listener();
  }
  function stop(): void {
    clearTimeout(timer);
    timer = undefined;
  }
  function plan(): void {
    if (timer !== undefined || visibility?.isVisible() === false || (!align && open().length === 0)) return;
    const delay = STEPS_MS[Math.min(step, STEPS_MS.length - 1)]!;
    timer = setTimeout(() => {
      timer = undefined;
      if (unheard()) return;
      step += 1;
      align = false;
      for (const one of open()) one.spent += delay;
      const before = reads.started();
      asked = read() ? before : undefined;
      tell();
      plan();
    }, delay);
  }
  visibility?.onChange(() => (visibility.isVisible() ? plan() : stop()));

  return {
    see(tasks) {
      const next = waitingOf(tasks, waiting);
      const settled = [...waiting.keys()].some((key) => !next.has(key));
      const fresh = [...next.keys()].some((key) => !waiting.has(key));
      waiting = next;
      align ||= settled;
      // Новое состояние ждут с начала ряда.
      if (settled || fresh) {
        step = 0;
        stop();
      }
      tell();
      plan();
    },
    late: {
      get: () => late,
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
}
