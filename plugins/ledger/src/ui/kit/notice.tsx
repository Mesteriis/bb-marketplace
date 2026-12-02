import type { ReactNode } from "react";
import "./notice.css";

export type NoticeTone = "info" | "warning" | "error";

/** The plugin's one message plate. Errors are announced at once, the rest politely unless `urgent`. */
export function Notice({ tone = "info", urgent, label, children, id }: {
  tone?: NoticeTone;
  urgent?: boolean;
  label?: string;
  children: ReactNode;
  id?: string;
}) {
  return <div id={id} className="ledger-notice" data-tone={tone} aria-label={label}
    role={tone === "error" || urgent ? "alert" : "status"}>{children}</div>;
}
