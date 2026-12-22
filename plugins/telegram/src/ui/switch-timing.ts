// Times one chat switch: row click, React commit with the new conversation, second animation
// frame after it. Uses only performance.now and rAF, which WKWebView has too.

export type SwitchSample = { commit: number; frame: number };
export type SwitchTimer = ReturnType<typeof createSwitchTimer>;

const batchSize = 20;
const batchDelayMs = 10_000;
// A chat that has not rendered by then (a topic list, a refused open) is not a switch.
const abandonedMs = 10_000;

export function createSwitchTimer({ now, frame, send }: {
  now: () => number;
  frame: (run: () => void) => void;
  send: (switches: SwitchSample[]) => void;
}) {
  let pending: { id: string; at: number } | undefined;
  let batch: SwitchSample[] = [];
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  function flush() {
    clearTimeout(scheduled);
    scheduled = undefined;
    if (!batch.length) return;
    const switches = batch;
    batch = [];
    send(switches);
  }
  return {
    flush,
    start(id: string) { pending = { id, at: now() }; },
    committed(id: string) {
      if (pending?.id !== id) return;
      const committed = now();
      const commit = committed - pending.at;
      pending = undefined;
      if (commit > abandonedMs) return;
      frame(() => frame(() => {
        batch.push({ commit, frame: now() - committed });
        if (batch.length >= batchSize) flush();
        else scheduled ??= setTimeout(flush, batchDelayMs);
      }));
    },
  };
}
