// The controls the forms of the roster screen share (P4-15): native elements, the colours of the theme.
import type { ReactNode } from "react";
import { refusalText } from "./refusal.ts";
import type { Outcome } from "./roster-commands.ts";
import type { RosterTranslator } from "./text.ts";

export const MAX_NAME = 80;
export const namedWell = (name: string): boolean => name.trim().length >= 1 && name.trim().length <= MAX_NAME;

export function TextField({ label, value, onChange }: { readonly label: string; readonly value: string; readonly onChange: (value: string) => void }) {
  return (
    <label data-part="field">
      <span>{label}</span>
      <input type="text" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export interface Option {
  readonly value: string;
  readonly label: string;
}

/** `options` null: there is no source, and nothing can be chosen. */
export function Choice({ t, label, empty, value, options, unavailable, onChange }: {
  readonly t: RosterTranslator;
  readonly label: string;
  readonly empty: string;
  readonly value: string;
  readonly unavailable?: { label: string; options: readonly Option[] } | undefined;
  readonly options: readonly Option[] | null | undefined;
  readonly onChange: (value: string) => void;
}) {
  const none = options === null ? t("roster.unconnected") : options === undefined ? t("common.loading") : empty;
  return (
    <label data-part="field">
      <span>{label}</span>
      <select value={value} disabled={options === null || options === undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">{none}</option>
        {options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        {unavailable && <optgroup label={unavailable.label} disabled>
          {unavailable.options.map(option => <option disabled key={option.value} value={option.value}>{option.label}</option>)}
        </optgroup>}
      </select>
    </label>
  );
}

export function Check({ label, checked, disabled, onChange }: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label data-part="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

/** A button that stays focusable while it cannot act. */
export function Action({ off, onClick, children }: { readonly off: boolean; readonly onClick: () => void; readonly children: ReactNode }) {
  return <button type="button" aria-disabled={off} onClick={() => { if (!off) onClick(); }}>{children}</button>;
}

const WORDS = { sending: "roster.sending", unconfirmed: "roster.unconfirmed", cancelled: "roster.cancelled" } as const;

/** What became of the command of a form. */
export function Report({ t, outcome, saved = "roster.saved" }: {
  readonly t: RosterTranslator;
  readonly outcome: Outcome | undefined;
  readonly saved?: "roster.saved" | "roster.publish.done";
}) {
  if (outcome === undefined) return null;
  if (outcome.kind === "refused") return <p role="alert">{refusalText(t, outcome.refusal)}</p>;
  return <p role="status">{t(outcome.kind === "saved" ? saved : WORDS[outcome.kind])}</p>;
}

export function ReadFailed({ t, text, retry }: { readonly t: RosterTranslator; readonly text: string; readonly retry: () => void }) {
  return <p role="alert">{text} <button type="button" onClick={retry}>{t("common.retry")}</button></p>;
}
