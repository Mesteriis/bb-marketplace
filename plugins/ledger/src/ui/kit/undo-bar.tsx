// «Отмена вместо подтверждений» (docs/specs/2026-12-13-ui-undo-design.md): the bar at the bottom of Ledger that offers
// the last quick action back for ten seconds. One for the app; a screen offers through `useUndoOffer`.
import { createContext, useContext, useSyncExternalStore } from "react";
import { Button } from "./button.tsx";
import type { Undo, UndoOffer } from "./undo.ts";
import "./undo-bar.css";

export const UndoContext = createContext<Undo | null>(null);

/** The way to offer an action back; outside an app that shows the bar it offers nothing. */
export function useUndoOffer(): (offer: UndoOffer) => void {
  const undo = useContext(UndoContext);
  return offer => undo?.offer(offer);
}

export function UndoBar({ undo }: { undo: Undo }) {
  const shown = useSyncExternalStore(undo.subscribe, undo.current, undo.current);
  // Always there, so the words are heard appearing.
  return <div className="ledger-undo" role="status" aria-live="polite" data-shown={shown ? true : undefined} data-state={shown?.state}>
    {shown && <>
      <span className="ledger-undo-text">{shown.text}</span>
      {(shown.state === "offered" || shown.state === "failed" || shown.state === "running") &&
        <Button rank="quiet" disabled={shown.state === "running"} onClick={() => void undo.take()}>{shown.state === "failed" ? "Повторить отмену" : "Отменить"}</Button>}
    </>}
  </div>;
}
