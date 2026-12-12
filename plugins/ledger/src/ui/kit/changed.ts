// «Сумма изменилась» (docs/specs/2026-12-12-ui-motion-design.md): a figure that changed under the owner's eyes is
// marked for a moment. Never the first figure, and never one the owner asked for by choosing another subject.
import { useEffect, useState } from "react";

export interface ChangedState { subject: string | undefined; value: string | undefined; marks: number }

/** How long the mark stands: the theme's `--ledger-motion-mark`. */
export const changedMarkMs = 600;

/** What is seen after `value` came for `subject`; the same object when nothing changed. `undefined` — being read. */
export function nextChanged(seen: ChangedState, subject: string | undefined, value: string | undefined): ChangedState {
  if (seen.subject !== subject) return { subject, value, marks: 0 };
  if (value === undefined || value === seen.value) return seen;
  return { subject, value, marks: seen.value === undefined ? seen.marks : seen.marks + 1 };
}

/** `true` for a moment after `value` changed while `subject` (what the figure is about) stayed the same. */
export function useChanged(value: string | undefined, subject?: string): boolean {
  const [seen, setSeen] = useState<ChangedState>({ subject, value, marks: 0 });
  const [marked, setMarked] = useState(false);
  const next = nextChanged(seen, subject, value);
  if (next !== seen) setSeen(next);
  useEffect(() => {
    if (!next.marks) {
      setMarked(false);
      return;
    }
    setMarked(true);
    const timer = setTimeout(() => setMarked(false), changedMarkMs);
    return () => clearTimeout(timer);
  }, [next.marks]);
  return marked;
}
