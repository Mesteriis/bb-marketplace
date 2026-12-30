import type { Changes, PipelinePort } from "./port.ts";

export function readWithin<T>(request: Promise<T>, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const cancel = () => rejectRead(new Error("read_timeout"));
  let rejectRead: (error: Error) => void;
  const deadline = new Promise<never>((_, reject) => {
    rejectRead = reject;
    timer = setTimeout(cancel, 10000);
    signal?.addEventListener("abort", cancel);
  });
  return Promise.race([request, deadline]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  });
}

export function watchChanges(
  port: Pick<PipelinePort, "changes" | "subscribe">,
  apply: (change: Changes, resync: boolean) => Promise<void>,
  failed: () => void,
  visible: () => boolean,
) {
  let seq: number | null = null,
    busy = false,
    again = false,
    stopped = false;
  const controller = new AbortController();
  let missed = 0;
  let recovering = false;
  let offset = Date.now() - performance.now();
  let resumed = false;
  let resetPending = false;
  function resume() {
    resumed = true;
    void refresh();
  }
  async function refresh() {
    if (stopped) return;
    missed = 0;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    const full = resetPending;
    resetPending = false;
    try {
      const cursor = full ? null : seq;
      const delta = await readWithin(port.changes(cursor), controller.signal);
      if (stopped) return;
      if (cursor !== null && delta.seq < cursor) resetPending = true;
      if (resetPending) {
        again = true;
        return;
      }
      // На macOS монотонный счётчик может стоять во сне. Настенные часы только выявляют разрыв.
      const current = Date.now() - performance.now();
      const resync = full || resumed || Math.abs(current - offset) > 2000;
      resumed = false;
      try {
        await apply(delta, resync);
        offset = current;
      } catch (error) {
        resumed ||= resync;
        throw error;
      }
      recovering = false;
      seq = delta.seq;
    } catch {
      resetPending ||= full;
      recovering = true;
      if (!stopped) failed();
    } finally {
      busy = false;
      if (again) {
        again = false;
        void refresh();
      }
    }
  }
  const off = port.subscribe((reset) => {
    if (reset) resetPending = true;
    void refresh();
  });
  // BB может переместить панель под другого предка. Видимость замедляет только фоновый опрос.
  const timer = setInterval(() => {
    if (recovering || (!document.hidden && visible()) || ++missed >= 4) void refresh();
  }, 15000);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("focus", resume);
  void refresh();
  const stop = () => {
    stopped = true;
    controller.abort();
    off();
    clearInterval(timer);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("focus", resume);
  };
  return Object.assign(stop, { refresh });
}
