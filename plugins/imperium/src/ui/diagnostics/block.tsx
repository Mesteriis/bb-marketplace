// One block of «Диагностика»: its title and, when the server has no source for it, that and nothing else.
import { useId, type ReactNode } from "react";
import type { DiagTranslator } from "./text.ts";

export function Block({ t, name, title, value, children }: {
  readonly t: DiagTranslator;
  readonly name: string;
  readonly title: string;
  /** The section of the answer; `null`: not connected. */
  readonly value: unknown;
  readonly children: ReactNode;
}) {
  const heading = useId();
  return (
    <section data-block={name} aria-labelledby={heading}>
      {/* Focusable: what held the focus in the block may be gone after a command (the release of the hold). */}
      <h3 id={heading} tabIndex={-1}>{title}</h3>
      {value === null ? <p>{t("diag.unconnected")}</p> : children}
    </section>
  );
}
