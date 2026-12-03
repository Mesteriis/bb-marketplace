import type { ReactNode } from "react";
import "./disclosure.css";

/** A folding block: the browser's keyboard behaviour, a chevron, content hidden from the tab order when folded. */
export function Disclosure({ label, children, defaultOpen }: { label: string; children?: ReactNode; defaultOpen?: boolean }) {
  return <details className="ledger-disclosure" open={defaultOpen}>
    <summary>{label}</summary>
    <div className="ledger-disclosure-body">{children}</div>
  </details>;
}
