// Вкладка «Требуют решения» (P4-06): обзор и очередь внимания. Команда уходит только явным выбором; опасное решение —
// через окно с последствиями, где фокус на «Отмена»; по таймауту и по закрытию окна ничего не отправляется.
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { UiStore } from "../state/view-state.ts";
import { ledgerOf, recordKey, type CommandLedger, type LedgerState } from "./command-ledger.ts";
import { mergeAttention } from "./merge.ts";
import { OverviewSection } from "./overview.tsx";
import type { AttentionItem, Candidate, CommandReply, Decision, Overview, ResolveBody, RightPanePort } from "./ports.ts";
import { questionText, readOnlyAnswer } from "./question.tsx";
import { labelOf, readingBody, rightT, stateText, TabFrame, useReading, useReadKey, type RightTranslator } from "./tab-frame.tsx";

const DECISIONS: Record<"spawn" | "send", readonly Decision[]> = { spawn: ["bind", "forged", "cancel"], send: ["retry", "delivered", "cancel"] };
/** «cancel» means different things for a launch and for a message, so it has two names. */
const wordOf = (decision: Decision, kind: "spawn" | "send") =>
  decision === "cancel" ? (kind === "spawn" ? "cancelSpawn" : "cancelSend") : decision;

const candidateValue = (candidate: Candidate) => `${candidate.nodeId}/${candidate.threadId}`;

/** A command the user has asked for; `consequence` is what the window names before a dangerous one. */
interface Command {
  readonly key: string;
  readonly label: string;
  readonly consequence: string;
  readonly run: () => Promise<CommandReply>;
}

/** A choice is good for the record revision it was made on, and until that record is answered. */
type Choices = Readonly<Record<string, { readonly value: string; readonly at: number }>>;

interface Look {
  /** Without rituals no label of the confirmation is shown (D1193). */
  readonly unasked: boolean;
  readonly t: RightTranslator;
  readonly port: RightPanePort;
  readonly name: string;
  readonly state: LedgerState;
  /** When the shown queue was asked for. */
  readonly readAt: number;
  readonly chosen: (key: string) => string | undefined;
  readonly choose: (key: string, value: string) => void;
  /** Sends at once, or opens the window when the record is dangerous. */
  readonly ask: (item: AttentionItem, command: Command) => void;
}

/** In flight, or answered and not yet re-read: nothing may be sent about the record. */
const blocked = ({ state, readAt }: Look, key: string): boolean => state.busy.has(key) || (state.closed.get(key) ?? 0) > readAt;

function radio(look: Look, item: AttentionItem, value: string, body: ReactNode): ReactNode {
  const key = recordKey(item);
  return (
    <label key={value} data-part="option">
      <input type="radio" name={`${look.name}-${item.id}`} value={value} checked={look.chosen(key) === value} onChange={() => look.choose(key, value)} />
      <span>{body}</span>
    </label>
  );
}

function optionsOf(look: Look, item: AttentionItem): ReactNode {
  const { t } = look;
  if (item.options.length === 0) return null;
  return (
    <fieldset disabled={blocked(look, recordKey(item))}>
      <legend>{t("right.queue.options")}</legend>
      {item.options.map((option) =>
        radio(look, item, option.id, (
          <>
            <b>{option.label}</b> {item.recommendedOptionId === option.id ? <span data-part="badge">{t("right.queue.recommended")}</span> : null}
            <span data-part="meta">{option.consequence}</span>
          </>
        )),
      )}
    </fieldset>
  );
}

function answerActions(look: Look, item: AttentionItem): ReactNode {
  const { t, port, state, ask } = look;
  const key = recordKey(item);
  const option = item.options.find((o) => o.id === look.chosen(key));
  const answer = () => {
    if (option === undefined) return;
    ask(item, { key, label: option.label, consequence: option.consequence, run: () => port.answer!(item.id, option.id, item.rev) });
  };
  return (
    <div data-part="actions">
      <button type="button" data-primary disabled={option === undefined || blocked(look, key)} onClick={answer}>
        {t(state.busy.has(key) ? "right.queue.sending" : "right.queue.answer")}
      </button>
      {option === undefined ? <span data-part="meta">{t("right.queue.pickOption")}</span> : null}
    </div>
  );
}

function candidatesOf(look: Look, item: AttentionItem): ReactNode {
  const found = item.reconcile?.candidates ?? [];
  if (found.length === 0) return null;
  return (
    <fieldset disabled={blocked(look, recordKey(item))}>
      <legend>{look.t("right.queue.candidates")}</legend>
      {found.map((candidate) => radio(look, item, candidateValue(candidate), `${candidate.nodeId} / ${candidate.threadId}`))}
    </fieldset>
  );
}

function decisionActions(look: Look, item: AttentionItem, reconcile: NonNullable<AttentionItem["reconcile"]>): ReactNode {
  const { t, port, state, ask } = look;
  const key = recordKey(item);
  const chosen = reconcile.candidates.find((c) => candidateValue(c) === look.chosen(key));
  const [busy, held] = [state.busy.has(key), blocked(look, key)];
  const decide = (decision: Decision) => {
    const body: ResolveBody = {
      intent_id: reconcile.intentId,
      decision,
      ...(decision === "bind" && chosen !== undefined ? { thread_ref: chosen } : {}),
    };
    const word = wordOf(decision, reconcile.intentKind);
    // The window names the very thread that is about to be bound.
    const label = body.thread_ref === undefined ? t(`right.decision.${word}`) : `${t(`right.decision.${word}`)}: ${body.thread_ref.nodeId} / ${body.thread_ref.threadId}`;
    ask(item, { key, label, consequence: t(`right.consequence.${word}`), run: () => port.resolve!(reconcile.openedSeq, body) });
  };
  const decisions = DECISIONS[reconcile.intentKind];
  return (
    <div data-part="actions">
      {decisions.map((decision) => (
        <button key={decision} type="button" data-decision={decision} disabled={held || (decision === "bind" && chosen === undefined)} onClick={() => decide(decision)}>
          {t(`right.decision.${wordOf(decision, reconcile.intentKind)}`)}
        </button>
      ))}
      {busy ? <span data-part="meta" role="status">{t("right.queue.sending")}</span> : null}
      {!busy && chosen === undefined && decisions.includes("bind") ? <span data-part="meta">{t("right.queue.pickCandidate")}</span> : null}
    </div>
  );
}

/** What the record offers: the choices and the buttons. A port without the decision offers nothing and says why. */
function offerOf(look: Look, item: AttentionItem): { readonly choices: ReactNode; readonly actions: ReactNode } {
  const { port, t } = look;
  // Вопрос конвейера решается в окне заявки, какой бы порт ни был у панели.
  if (item.pipeline !== undefined) return { choices: readOnlyAnswer(t, item), actions: null };
  if (item.reconcile === null) {
    if (port.answer === undefined) return { choices: readOnlyAnswer(t, item), actions: null };
    return { choices: optionsOf(look, item), actions: answerActions(look, item) };
  }
  if (port.resolve === undefined) return { choices: readOnlyAnswer(t, item), actions: null };
  return { choices: candidatesOf(look, item), actions: decisionActions(look, item, item.reconcile) };
}

function record(look: Look, item: AttentionItem): ReactNode {
  const { t, state } = look;
  const refusal = state.errors.get(recordKey(item));
  const kind = item.dangerous ? "right.queue.dangerous" : (`right.queue.${item.kind}` as const);
  const offer = offerOf(look, item);
  return (
    <article key={item.id} data-item={item.id} data-dangerous={item.dangerous} tabIndex={-1}>
      <div data-part="actions">
        <span data-part="badge">{t(kind)}</span>
        {item.reconcile?.advisory === true && !look.unasked ? <span data-part="badge">{t("right.queue.advisory")}</span> : null}
        <span data-part="meta">{t("right.queue.source", { source: labelOf(`right.source.${item.source}`) ?? item.source })}</span>
      </div>
      <p data-part="question">{questionText(t, item)}</p>
      {offer.choices}
      <p data-part="meta">
        {`${item.blockedTaskIds.length === 0 ? t("right.queue.blocksNone") : t("right.queue.blocks", { tasks: item.blockedTaskIds.join(", ") })}. ${t("right.queue.noTimeout")}.`}
      </p>
      {offer.actions}
      {refusal === undefined ? null : <p role="alert">{t("right.queue.failed", { code: "code" in refusal ? refusal.code : t("right.queue.badReply") })}</p>}
    </article>
  );
}

interface ConfirmProps {
  readonly t: RightTranslator;
  readonly question: string;
  readonly command: Command;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

/**
 * While the window is open and on screen the keyboard belongs to it, wherever the focus has gone: Escape closes without sending, Tab
 * goes round the two buttons, F6 does not leave for the areas behind. Listened on the document, before the shell.
 */
function useWindowKeys(dialog: RefObject<HTMLDivElement | null>, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab" && event.key !== "F6") return;
      // Not on screen (a hidden area of a narrow panel): the keys are not the window's.
      if (dialog.current!.closest("[inert], [hidden]") !== null) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") return close.current();
      const buttons = Array.from(dialog.current!.querySelectorAll<HTMLElement>("button"));
      const at = buttons.indexOf(document.activeElement as HTMLElement);
      const step = event.key === "F6" ? 0 : event.shiftKey ? -1 : 1;
      buttons[at === -1 ? 0 : (at + step + buttons.length) % buttons.length]?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [dialog]);
}

function ConfirmWindow({ t, question, command, onConfirm, onClose }: ConfirmProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const title = useId();
  useEffect(() => dialog.current?.querySelector<HTMLElement>('[data-part="cancel"]')?.focus(), []);
  useWindowKeys(dialog, onClose);
  return (
    <div data-part="backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1}>
        <h4 id={title}>{t("right.confirm.title")}</h4>
        <p>{question}</p>
        <p><b>{command.label}</b></p>
        <p>{command.consequence}</p>
        <div data-part="actions">
          <button type="button" data-primary onClick={onConfirm}>{t("right.confirm.confirm")}</button>
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
        </div>
      </div>
    </div>
  );
}

interface Data {
  readonly items: readonly AttentionItem[];
  readonly more: boolean;
  /** Undefined: the port has no overview. */
  readonly overview: Overview | undefined;
  readonly readAt: number;
}

interface QueueProps {
  readonly t: RightTranslator;
  readonly port: RightPanePort;
  readonly data: Data;
  readonly ledger: CommandLedger;
  readonly state: LedgerState;
}

function Queue({ t, port, data, ledger, state }: QueueProps) {
  const name = useId();
  const [choices, setChoices] = useState<Choices>({});
  const [asked, setAsked] = useState<Command | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const queue = mergeAttention(data.items);
  const chosen = (key: string): string | undefined => {
    const choice = choices[key];
    return choice !== undefined && choice.at > (state.closed.get(key) ?? 0) ? choice.value : undefined;
  };
  const choose = (key: string, value: string) => setChoices((all) => ({ ...all, [key]: { value, at: ledger.stamp() } }));
  const send = (command: Command) => {
    // The pressed control is about to be disabled: the focus moves to its record, not to nowhere.
    (document.activeElement?.closest("[data-item]") as HTMLElement | null)?.focus();
    ledger.send(command.key, command.run);
  };
  const ask = (item: AttentionItem, command: Command) => {
    if (!item.dangerous) return send(command);
    opener.current = document.activeElement as HTMLElement;
    setAsked(command);
  };
  const close = () => {
    setAsked(null);
    opener.current?.focus();
  };
  // A record that has left the queue, or got a new revision, takes its window with it.
  const pending = queue.find((item) => recordKey(item) === asked?.key);
  const unasked = useConfirmFree();
  const look: Look = { unasked, t, port, name, state, readAt: data.readAt, chosen, choose, ask };
  return (
    <>
      {data.overview === undefined ? null : <OverviewSection t={t} overview={data.overview} />}
      {data.more ? <p data-part="truncated">{t("right.truncated")}</p> : null}
      {queue.length === 0 ? stateText(t("right.queue.empty")) : queue.map((item) => record(look, item))}
      {asked === null || pending === undefined ? null : (
        <ConfirmWindow t={t} question={questionText(t, pending)} command={asked} onClose={close} onConfirm={() => { close(); if (!blocked(look, asked.key)) send(asked); }} />
      )}
    </>
  );
}

export function AttentionTab({ store, port, t = rightT }: { readonly store: UiStore; readonly port?: RightPanePort | undefined; readonly t?: RightTranslator }) {
  const { key, projectId } = useReadKey(store);
  const ledger = ledgerOf(port);
  const state = useSyncExternalStore(ledger.subscribe, ledger.state);
  const read = port === undefined
    ? undefined
    : async (): Promise<Data> => {
        const readAt = ledger.stamp();
        const [page, overview] = await Promise.all([port.attention(projectId), port.overview?.(projectId)]);
        return { items: page.items, more: page.more, overview, readAt };
      };
  const reading = useReading(key, port, read, projectId ?? "");
  // Every accepted command asks for a new read, also one sent before this instance of the tab was mounted.
  const answered = useRef(state.answered);
  const since = useRef(state.answered);
  useEffect(() => {
    if (answered.current === state.answered) return;
    answered.current = state.answered;
    reading.reread();
  });
  const notice = state.answered > since.current ? state.notice : null;
  // The answered record leaves the queue with the focus in it; the word about it takes the focus over.
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice !== null && document.activeElement === document.body) said.current?.focus();
  });
  return (
    <TabFrame name="attention">
      {notice === null ? null : <p ref={said} role="status" tabIndex={-1}>{t(`right.queue.${notice}`)}</p>}
      {port === undefined ? stateText(t("right.unconnected")) : readingBody(t, reading, (data) => <Queue t={t} port={port} data={data} ledger={ledger} state={state} />)}
    </TabFrame>
  );
}
