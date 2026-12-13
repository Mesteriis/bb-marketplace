// «Отмена вместо подтверждений» (docs/specs/2026-12-13-ui-undo-design.md): a quick action is done at once and offered
// back for ten seconds. One offer at a time for the whole app: a newer one replaces the older.

export const undoWindowMs = 10_000;
export type UndoOffer = { text: string; undo(): Promise<void> };
/** What the bar says: the offer, the way back running, done, or failed with the reason (then it can be tried again). */
export type UndoState = { text: string; state: "offered" | "running" | "done" | "failed" };
type Timers = { after(run: () => void, ms: number): () => void };

const browserTimers: Timers = { after: (run, ms) => { const id = setTimeout(run, ms); return () => clearTimeout(id); } };

export function createUndo(timers: Timers = browserTimers) {
  const listeners = new Set<() => void>();
  let shown: UndoState | null = null;
  let offer: UndoOffer | null = null;
  let stop: (() => void) | undefined;
  const set = (next: UndoState | null) => { shown = next; for (const listener of listeners) listener(); };
  /** Each change starts the ten seconds anew: a failure or a result stands as long as the offer did. */
  const expire = () => { stop?.(); stop = timers.after(() => { offer = null; set(null); }, undoWindowMs); };
  return {
    current: () => shown,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    offer(next: UndoOffer) { offer = next; set({ text: next.text, state: "offered" }); expire(); },
    drop() { stop?.(); offer = null; set(null); },
    async take() {
      const taking = offer;
      if (!taking || shown?.state === "running") return;
      // The way back runs as long as it needs: the ten seconds wait for it.
      stop?.();
      set({ text: taking.text, state: "running" });
      let result: UndoState;
      try {
        await taking.undo();
        result = { text: "Отменено.", state: "done" };
      } catch (error) {
        result = { text: `Не отменено: ${error instanceof Error ? error.message : "действие не выполнено."}`, state: "failed" };
      }
      // A newer action offered meanwhile keeps its own offer.
      if (offer !== taking) return;
      if (result.state === "done") offer = null;
      set(result);
      expire();
    },
  };
}
export type Undo = ReturnType<typeof createUndo>;
