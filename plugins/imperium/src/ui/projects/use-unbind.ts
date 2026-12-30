// The unbind command of a row: confirmation, the one command in flight and its refusal.
import { useState } from "react";
import type { BindingRow, ProjectsAnswer, ProjectsPort } from "../ports.ts";
import { refusalReason } from "./binding-dialog.tsx";
import type { ProjectsTranslator } from "./server-badge.tsx";

type Phase = "asked" | "sending";

/** A copy with the entry set, or removed for `undefined`. */
function withEntry<V>(map: ReadonlyMap<string, V>, key: string, value: V | undefined): ReadonlyMap<string, V> {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
}

/** Whether the focus is on the confirmation of this binding. */
function asking(bindingId: string): boolean {
  const held = document.activeElement?.getAttribute("data-focus");
  return held === `confirm:${bindingId}` || held === `keep:${bindingId}`;
}

/**
 * Unbinding with a confirmation. Every binding asks, sends and is answered on its own; while its command is in flight
 * it can neither be taken back nor sent again. A refusal or a failure stays at its row.
 */
export function useUnbind(port: ProjectsPort | undefined, reload: () => void, want: (key: string) => void, t: ProjectsTranslator) {
  const [phases, setPhases] = useState<ReadonlyMap<string, Phase>>(new Map());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const phase = (bindingId: string, next: Phase | undefined) => setPhases((old) => withEntry(old, bindingId, next));
  const error = (bindingId: string, text: string | undefined) => setErrors((old) => withEntry(old, bindingId, text));
  const ask = (bindingId: string) => {
    want(`confirm:${bindingId}`);
    error(bindingId, undefined);
    phase(bindingId, "asked");
  };
  const keep = (bindingId: string) => {
    if (phases.get(bindingId) === "sending") return;
    want(`unbind:${bindingId}`);
    phase(bindingId, undefined);
  };
  const settle = (bindingId: string, text: string | undefined) => {
    if (text !== undefined) {
      // The focus returns to the refused row only if it is still there.
      if (asking(bindingId)) want(`unbind:${bindingId}`);
      error(bindingId, text);
    }
    phase(bindingId, undefined);
    reload();
  };
  const refusedText = (answer: ProjectsAnswer) =>
    answer.ok ? undefined : t("projects.unbind.refused", { reason: refusalReason(t, answer.error) });
  const confirm = ({ bindingId, rev }: BindingRow) => {
    if (port?.unbind === undefined || phases.get(bindingId) === "sending") return;
    phase(bindingId, "sending");
    port.unbind(bindingId, rev).then(
      (answer) => settle(bindingId, refusedText(answer)),
      () => settle(bindingId, t("projects.unbind.failed")),
    );
  };
  return { phases, errors, ask, keep, confirm, available: port?.unbind !== undefined };
}

export type Unbind = ReturnType<typeof useUnbind>;
