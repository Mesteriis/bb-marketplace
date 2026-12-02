import type { ReactNode } from "react";
import "./empty-state.css";

/** One line of muted text instead of a framed placeholder. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="ledger-empty-state">{children}</p>;
}
