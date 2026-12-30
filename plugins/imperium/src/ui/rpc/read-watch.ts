// D1113: учёт чтений панели. Области читают сами и порознь; кнопке «Обновить» нужно знать только, идёт ли хоть одно чтение
// и был ли сбой. Команды и вход владельца не считаются: их исход окно показывает там, где их отправили.
import { RPC_TIMEOUT_MS, type PanelRpc } from "./panel-rpc.ts";

export interface ReadCount {
  readonly pending: number;
  /** Сбои за всё время: сравнивают до и после. */
  readonly failed: number;
}

export interface ReadWatch {
  /** Тот же клиент, что под ним: ответы и броски доходят как есть. */
  readonly rpc: PanelRpc;
  state(): ReadCount;
  /** Чтения, начатые за всё время: по ним видно, читает ли кто-нибудь (D1147). */
  started(): number;
  subscribe(listener: () => void): () => void;
}

const isRead = (method: string): boolean => method.startsWith("view.") || method === "projects.list" || method === "projects.candidates";

function refused(reply: unknown, input: unknown): boolean {
  const answer = reply as { ok?: unknown; code?: unknown } | null | undefined;
  const projectId = (input as { projectId?: unknown } | null | undefined)?.projectId;
  return answer?.ok !== true && !(answer?.ok === false && answer.code === "not_found" && typeof projectId === "string");
}

export function watchReads(client: PanelRpc): ReadWatch {
  let count: ReadCount = { pending: 0, failed: 0 };
  const listeners = new Set<() => void>();
  const set = (pending: number, failed: number): void => {
    count = { pending, failed };
    for (const listener of [...listeners]) listener();
  };
  let started = 0;
  function watch(reply: Promise<unknown>, input: unknown): void {
    started += 1;
    set(count.pending + 1, count.failed);
    let open = true;
    const done = (failed: boolean): void => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      set(count.pending - 1, count.failed + (failed ? 1 : 0));
    };
    // Порты перестают ждать по тому же сроку (`ask`): клиент, не ответивший никогда, — сбой, а не вечное чтение.
    const timer = setTimeout(() => done(true), RPC_TIMEOUT_MS);
    reply.then((value) => done(refused(value, input)), () => done(true));
  }
  return {
    rpc: {
      call(method, input) {
        const reply = client.call(method, input);
        if (isRead(method)) watch(reply, input);
        return reply;
      },
    },
    state: () => count,
    started: () => started,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
