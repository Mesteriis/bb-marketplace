// Общее чтение хоста для адаптеров Providers, Hosts, Projects и Skills (P3C-05b): только чтение, ничего не повторяется.
// Предел времени и отмена только прекращают ожидание; сбой хоста классифицирует `classifyHostError` (оригинал — в `originalDetail`).
// Таймаут чтения — `AdapterTimeout`, отмена и сбой — `AdapterUnavailable`: неопределённого исхода у чтения нет (ADR-0004 §2а.5).
import { adapterError, type AdapterResult, type CallOptions } from "../../core/ports/index.ts";
import { classifyHostError } from "./dto-mapping.ts";

export interface HostReaderDeps {
  /** Предел времени вызова по умолчанию, мс; `CallOptions.timeoutMs` его перекрывает. */
  readonly defaultTimeoutMs: number;
}

export type HostRead = <T>(options: CallOptions | undefined, call: (signal: AbortSignal) => Promise<T>) => Promise<AdapterResult<T>>;

// `op: "spawn"` здесь лишь отключает чтение 404 как «тред не найден» (`thread_not_found`): адаптеры не про треды.
const READ_CONTEXT = { mutating: false, op: "spawn" } as const;

export function createHostReader(deps: HostReaderDeps): HostRead {
  const timeoutOf = (options: CallOptions | undefined): number =>
    options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : deps.defaultTimeoutMs;

  return async function read<T>(options: CallOptions | undefined, call: (signal: AbortSignal) => Promise<T>): Promise<AdapterResult<T>> {
    const external = options?.signal;
    if (external?.aborted) return { ok: false, error: adapterError("AdapterUnavailable", "call aborted before it was sent") };
    const ms = timeoutOf(options);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const guard = new Promise<AdapterResult<T>>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ ok: false, error: adapterError("AdapterTimeout", `host call timed out after ${ms} ms`) });
      }, ms);
      if (external) {
        onAbort = () => {
          controller.abort();
          resolve({ ok: false, error: adapterError("AdapterUnavailable", "host call aborted") });
        };
        external.addEventListener("abort", onAbort, { once: true });
      }
    });
    try {
      const work = new Promise<T>((resolve) => resolve(call(controller.signal))).then(
        (value): AdapterResult<T> => ({ ok: true, value }),
        (e: unknown): AdapterResult<T> => ({ ok: false, error: classifyHostError(e, READ_CONTEXT) }),
      );
      return await Promise.race([work, guard]);
    } finally {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      if (external && onAbort) external.removeEventListener("abort", onAbort);
    }
  };
}
