// Общая обвязка вкладок правой панели (P4-06): переводчик, стиль, состояние чтения по таблице карточки.
// BB монтирует свои вкладки вне корня оболочки, поэтому стиль у панели свой.
import { useEffect, useState, type ReactNode } from "react";
import type { CommonKey } from "../../core/i18n/keys/common.ts";
import type { UiRightKey } from "../../core/i18n/keys/ui-right.ts";
import { BOARD_RU } from "../i18n/ru/board.ts";
import { ru } from "../i18n/ru.ts";
import { UI_RIGHT_RU } from "../i18n/ru/ui-right.ts";
import { createTranslator, type Translator } from "../i18n/translator.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { ReadRefusal } from "./ports.ts";
import { afterColon } from "../refusal-text.ts";

export type RightKey = UiRightKey | CommonKey;
export type RightTranslator = Translator<RightKey>;

// Until the integrator adds the `ui-right` area to the aggregators, the panel merges it itself.
function underTest(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.VITEST !== undefined || env?.NODE_ENV === "test";
}

const catalogue: Readonly<Record<string, string>> = { ...ru, ...BOARD_RU, ...UI_RIGHT_RU };
export const rightT: RightTranslator = createTranslator(catalogue, { strict: underTest() });

/** A label for a machine value of the catalogue; null: the catalogue has no word for it. */
export const labelOf = (key: string): string | null => (Object.hasOwn(catalogue, key) ? createTranslator(catalogue, { strict: true })(key) : null);

const AT = "[data-imperium-right]";
// Colours come from the BB theme tokens only; the focus ring is never removed.
const STYLE = `
${AT} { display: flex; flex-direction: column; gap: 10px; padding: 8px 12px 20px; font-size: 13px; line-height: 1.45; color: var(--foreground); overflow-wrap: anywhere; }
${AT} :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
${AT} h3, ${AT} h4, ${AT} p, ${AT} ul, ${AT} ol, ${AT} dl, ${AT} dd { margin: 0; padding: 0; }
${AT} h3 { font-size: 15px; line-height: 1.3; }
${AT} h4 { font-size: 12px; }
${AT} ul, ${AT} ol { list-style: none; }
${AT} button { min-height: 32px; padding: 4px 12px; border: 1px solid var(--border); border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
${AT} button:hover:not(:disabled) { background: var(--accent, var(--muted)); }
${AT} button:disabled { opacity: .55; cursor: default; }
${AT} button[data-primary] { background: var(--primary); border-color: var(--primary); color: var(--primary-foreground); font-weight: 600; }
${AT} button[data-primary]:hover:not(:disabled) { background: var(--primary); filter: brightness(1.08); }
${AT} button[aria-disabled="true"] { opacity: .55; cursor: default; filter: none; }
${AT} [data-part="step-block"] { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
${AT} [data-part="stop"] { align-self: flex-start; }
${AT} [data-part="step-reason"] { font-weight: 600; }
${AT} [data-part="step-reason"][data-why="failed"], ${AT} [data-part="step-block"] [role="alert"] { font-weight: 600; color: var(--destructive); }
${AT} [data-part="criterion-state"] { font-weight: 650; }
${AT} [data-part="check-report"] ul { list-style: disc; margin: 2px 0 0; padding-left: 16px; }
${AT} [data-part="check-report"] code { font-size: 11.5px; }
${AT} [data-part="meta"] { display: block; color: var(--muted-foreground); font-size: 11.5px; }
${AT} [data-part="state"] { padding: 14px; border: 1px dashed var(--border); border-radius: 8px; color: var(--muted-foreground); }
${AT} [data-part="state"] button { margin-top: 8px; }
${AT} [data-part="corrupt"], ${AT} [data-part="truncated"], ${AT} [data-part="more"] { padding: 6px 10px; border-left: 3px solid var(--border); color: var(--muted-foreground); font-size: 11.5px; }
${AT} [data-part="corrupt"] { border-left-color: var(--destructive); color: var(--foreground); }
${AT} [data-part="readonly"] { color: var(--muted-foreground); }
${AT} details { border-top: 1px solid var(--border); }
${AT} summary { min-height: 32px; padding: 7px 0; font-weight: 650; cursor: pointer; }
${AT} [data-part="count"] { margin-left: 6px; padding: 0 6px; border-radius: 20px; background: var(--muted); font-size: 11px; font-weight: 700; }
${AT} [data-part="section-body"] { display: grid; gap: 8px; padding-bottom: 10px; }
${AT} [data-part="section-body"] li + li, ${AT} [data-part="events"] > li + li { border-top: 1px solid var(--border); }
${AT} [data-part="section-body"] li { padding: 4px 0; }
${AT} dl { display: grid; grid-template-columns: minmax(90px, auto) minmax(0, 1fr); gap: 4px 10px; }
${AT} dt { color: var(--muted-foreground); }
${AT} [data-part="badge"] { display: inline-block; padding: 1px 7px; border-radius: 10px; background: var(--muted); font-size: 11px; font-weight: 650; }
${AT} [data-part="overview"] { display: grid; gap: 4px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--card, transparent); }
${AT} article { display: grid; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--card, transparent); }
${AT} article[data-dangerous="true"] { border-color: var(--destructive); }
${AT} [data-part="question"] { font-weight: 600; }
${AT} fieldset { display: grid; gap: 6px; min-width: 0; margin: 0; padding: 0; border: 0; }
${AT} legend { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
${AT} [data-part="option"] input { flex: none; margin: 2px 0 0; accent-color: var(--primary); }
${AT} [data-part="option"] { display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px; border: 1px solid var(--border); border-radius: 8px; cursor: pointer; }
${AT} [data-part="option"]:has(input:checked) { border-color: var(--primary); background: var(--accent, var(--muted)); }
${AT} [data-part="actions"] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
${AT} [data-part="events"] > li { display: grid; gap: 2px; padding: 8px 0; }
${AT} [data-part="backdrop"] { position: fixed; z-index: 8; inset: 0; display: grid; place-items: center; padding: 16px; background: rgb(10 10 18 / 45%); }
${AT} [role="dialog"] { display: grid; gap: 10px; width: min(420px, 100%); max-height: 100%; overflow: auto; padding: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--card, var(--background)); }
`;

export function TabFrame({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div data-imperium-right={name} tabIndex={-1}>
      <style>{STYLE}</style>
      {children}
    </div>
  );
}

export const stateText = (text: string): ReactNode => <p data-part="state">{text}</p>;

/** The parts of the store every read depends on; a change of any of them asks the port again. */
export function useReadKey(store: UiStore) {
  const revision = useUiValue(store, (s) => s.revision);
  const reconnects = useUiValue(store, (s) => s.reconnects);
  const projectId = useUiValue(store, (s) => s.view.projectId);
  return { projectId, key: JSON.stringify([revision, reconnects, projectId]) };
}

type Answer<T> = { readonly value: T } | { readonly failure: unknown };

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface Reading<T> {
  /** undefined: nothing has answered for this scope yet. */
  readonly answer: Answer<T> | undefined;
  /** A later read of the same scope failed: what was read before stays (D1147). */
  readonly stale?: { readonly failure: unknown } | undefined;
  /** Reads again keeping what is shown: after a command. */
  readonly reread: () => void;
  /** After a refused read: from «Загрузка», or keeping what was read before. */
  readonly retry: () => void;
}

interface Held<T> {
  readonly scope: string;
  readonly answer: Answer<T>;
  readonly stale?: { readonly failure: unknown };
}

/** A failure does not take away what was already read of the same scope. */
function refused<T>(old: Held<T> | undefined, scope: string, failure: unknown): Held<T> {
  if (old?.scope === scope && "value" in old.answer) return { scope, answer: old.answer, stale: { failure } };
  return { scope, answer: { failure } };
}

/**
 * One read per key; `scope` is what is read (the task, the project). A new key of the same scope keeps the answer on screen
 * until the new one comes (D1147); another scope is read from «Загрузка». An answer that arrives after the key changed is
 * dropped. `read` undefined: nothing to ask.
 */
export function useReading<T>(key: string, source: unknown, read: (() => Promise<T>) | undefined, scope: string): Reading<T> {
  const [held, setHeld] = useState<Held<T>>();
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (read === undefined) return;
    let current = true;
    // A throw of the port is a refused read like a rejected promise, not a broken tab.
    new Promise<T>((resolve) => resolve(read())).then(
      (value) => { if (current) setHeld({ scope, answer: { value } }); },
      (failure: unknown) => { if (current) setHeld((old) => refused(old, scope, failure)); },
    );
    return () => { current = false; };
  }, [key, again, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = held?.scope === scope ? held : undefined;
  const reread = () => setAgain((n) => n + 1);
  return {
    answer: shown?.answer,
    stale: shown?.stale,
    reread,
    retry: () => { if (shown !== undefined && "failure" in shown.answer) setHeld(undefined); reread(); },
  };
}

/** Nothing has been asked because something is not chosen: said as it is, with nothing to retry. */
const NOT_ASKED: Readonly<Record<string, RightKey>> = { no_project: "right.events.pickProject" };

/** A refusal is worded by its code; any other failure of the port is shown by its own message. */
function failureWords(t: RightTranslator, failure: unknown): string {
  if (!(failure instanceof ReadRefusal)) return messageOf(failure);
  return afterColon(labelOf(`right.read.${failure.code}`) ?? t("right.read.other", { code: failure.code }));
}

/** A refused read in words, with its retry. */
function refusal(t: RightTranslator, failure: unknown, retry: () => void): ReactNode {
  return (
    <div data-part="state" role="alert">
      <p>{t("right.failed", { details: failureWords(t, failure) })}</p>
      <button type="button" onClick={(event) => {
        // The button goes with the refusal: the focus stays in the tab, not at the top of the page.
        event.currentTarget.closest<HTMLElement>("[data-imperium-right]")?.focus();
        retry();
      }}>{t("common.retry")}</button>
    </div>
  );
}

/** Rows 3, 4 and 7 of the card's table: loading, a refused read with its retry, else the data. */
export function readingBody<T>(t: RightTranslator, { answer, stale, retry }: Reading<T>, data: (value: T) => ReactNode): ReactNode {
  if (answer === undefined) return <p data-part="state" role="status">{t("common.loading")}</p>;
  if ("failure" in answer) {
    const { failure } = answer;
    const notAsked = failure instanceof ReadRefusal ? NOT_ASKED[failure.code] : undefined;
    return notAsked === undefined ? refusal(t, failure, retry) : stateText(t(notAsked));
  }
  // The same two places with and without the failure: the data is not mounted anew.
  return (
    <>
      {stale === undefined ? null : refusal(t, stale.failure, retry)}
      {data(answer.value)}
    </>
  );
}
