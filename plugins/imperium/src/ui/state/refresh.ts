// D1113: «Обновить» и возврат на вкладку. Перечитывание — тем же ревизионным ключом, что после команды; идёт ли оно и
// удалось ли, видно по чтениям, которые оно вызвало. Периодического опроса нет.

export type RefreshState = "idle" | "reading" | "failed";

export interface Refresh {
  state(): RefreshState;
  subscribe(listener: () => void): () => void;
  /** Перечитать; пока прошлое перечитывание идёт, ничего не делает. */
  now(): void;
  /**
   * То же без «Обновляется…» — для чтений, о которых не просили (D1136); сбой виден так же. `false` — не начал: идёт
   * прежнее перечитывание.
   */
  quiet(): boolean;
}

interface Reads {
  state(): { readonly pending: number; readonly failed: number };
  subscribe(listener: () => void): () => void;
}

/** Области начинают читать в эффектах после смены ревизии: раньше этого срока «чтений нет» ничего не значит. */
const SETTLE_MS = 200;

/** Одно идущее перечитывание. */
interface Watching {
  readonly failedBefore: number;
  readonly quiet: boolean;
  early: boolean;
}

export function createRefresh(changed: () => void, reads: Reads): Refresh {
  let state: RefreshState = "idle";
  let watching: Watching | undefined;
  const listeners = new Set<() => void>();
  const set = (next: RefreshState): void => {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const settle = (): void => {
    const { pending, failed } = reads.state();
    if (watching === undefined || watching.early || pending > 0) return;
    const bad = failed > watching.failedBefore;
    watching = undefined;
    set(bad ? "failed" : "idle");
  };
  reads.subscribe(() => {
    const mine = watching;
    if (mine === undefined || mine.early || reads.state().pending > 0) return;
    // Следующее чтение может начаться из обработчика ответа на предыдущее.
    setTimeout(() => { if (watching === mine) settle(); }, 0);
  });
  function start(quiet: boolean): void {
    const mine = { failedBefore: reads.state().failed, quiet, early: true };
    watching = mine;
    if (!quiet) set("reading");
    try {
      changed();
    } catch {
      watching = undefined;
      set("failed");
      return;
    }
    setTimeout(() => {
      mine.early = false;
      settle();
    }, SETTLE_MS);
  }
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    now() {
      if (watching === undefined || watching.quiet) start(false);
    },
    quiet() {
      if (watching !== undefined) return false;
      start(true);
      return true;
    },
  };
}
