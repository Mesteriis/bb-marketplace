// «Разбор» (docs/specs/2026-12-12-ui-triage-design.md): the proposed transfers between the owner's accounts, one at a
// time, by the keyboard or the buttons. The owner decides every pair; plain ones may be confirmed together after seeing
// the list. The last decision is taken back. The screen reads and acts through its props only.
// The keys are the screen's own: Ledger shares its document with BB, so they are heard only while the focus is inside
// the screen. It takes the focus when it opens and takes it back when a decision removed the focused button.
import { useEffect, useReducer, useRef, useState, type KeyboardEvent } from "react";
import type { QueuedTransfer } from "../../core/accounts/contract.ts";
import { Button } from "../kit/button.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { keyAction, obviousPairs, pairKey, sideText, triageKeys, triageReducer, triageView, type TriageDecision, type TriageEntry, type TriageKey } from "./model.ts";
import "./triage.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export interface TriageProps {
  queue: Resource<readonly QueuedTransfer[]>;
  accountTitle(id: string): string;
  /** Decides the pairs in turn and reads the queue again; answers how many were decided and what stopped the rest. */
  decide(steps: readonly { pair: QueuedTransfer; decision: TriageDecision }[]): Promise<{ done: number; problem?: string }>;
  /**
   * Takes the decisions back, every one tried, and reads the queue again: `kept` — those that could not be taken back
   * yet (with `problem`, why), `gone` — how many were taken back elsewhere before.
   */
  takeBack(entries: readonly TriageEntry[]): Promise<{ kept: readonly TriageEntry[]; undone: number; gone: number; problem?: string }>;
  retry(): void;
  /** «Очередь» of Inbox: what else waits. */
  openQueue(): void;
}

const count = (value: number, one: string, few: string, many: string) => {
  const last = value % 10, teen = value % 100 >= 11 && value % 100 <= 14;
  return `${String(value)} ${!teen && last === 1 ? one : !teen && last >= 2 && last <= 4 ? few : many}`;
};
const pairsText = (value: number) => count(value, "пара", "пары", "пар");
const transfersText = (value: number) => count(value, "перевод", "перевода", "переводов");
/** The key as `aria-keyshortcuts` names it; the button's name is its words alone. */
const shortcut: Partial<Record<TriageKey, string>> = { confirm: "Enter", reject: "Backspace", skip: "ArrowRight", undo: "Z" };
const typing = (element: Element | null) => element instanceof HTMLElement && (element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName));

function Side({ label, side }: { label: string; side: ReturnType<typeof sideText> }) {
  return <div className="ledger-triage-side">
    <dt>{label}</dt>
    <dd className="ledger-triage-account">{side.account}</dd>
    <dd className="ledger-triage-sum">{side.sum}</dd>
    <dd className="ledger-triage-day">{side.day}</dd>
    <dd className="ledger-triage-words">{side.words || "Без описания"}</dd>
  </div>;
}

export function Triage({ queue, accountTitle, decide, takeBack, retry, openQueue }: TriageProps) {
  const [state, dispatch] = useReducer(triageReducer, { skipped: [], done: [] });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const [problem, setProblem] = useState("");
  const [help, setHelp] = useState(false);
  const [together, setTogether] = useState(false);
  const pairs = queue.status === "ready" ? queue.value : [];
  const view = triageView(pairs, state);
  const plain = obviousPairs(pairs);
  const root = useRef<HTMLDivElement>(null);
  /** An action began with the focus on the screen: it is brought back if the action took the focused control away. */
  const held = useRef(false);
  const hold = () => { held.current ||= !!root.current?.contains(document.activeElement); };
  // Opening the screen gives it the keys — unless the owner is typing somewhere (BB's composer beside the page).
  useEffect(() => { if (!typing(document.activeElement)) root.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!held.current || busy || together) return;
    held.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) root.current?.focus({ preventScroll: true });
  });

  async function act(steps: readonly { pair: QueuedTransfer; decision: TriageDecision }[], done: (count: number) => string) {
    if (busy || !steps.length) return;
    hold();
    setBusy(true);
    setProblem("");
    try {
      const result = await decide(steps);
      dispatch({ type: "decided", entries: steps.slice(0, result.done).map(step => ({ key: pairKey(step.pair), decision: step.decision, pair: step.pair })) });
      setSaid(result.done ? done(result.done) : "");
      if (result.problem) setProblem(result.problem);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Решение не записано.");
    } finally {
      setBusy(false);
    }
  }
  async function undo() {
    if (busy || !view.last) return;
    const entries = view.last;
    hold();
    setBusy(true);
    setProblem("");
    try {
      // What could not be taken back stays the last step, to be tried again; the rest of the step is back already.
      const result = await takeBack(entries);
      const back = entries.length - result.kept.length;
      dispatch({ type: "undone", keep: result.kept });
      setSaid(!back ? "" : result.kept.length ? `Отменено ${String(back)} из ${String(entries.length)}.`
        : entries.length > 1 ? `Отменено: ${pairsText(entries.length)} снова в очереди.`
        : result.gone ? "Решение уже было отменено." : "Решение отменено: пара снова в очереди.");
      if (result.kept.length) setProblem(`${result.problem ?? "Решение не отменено."}${back ? " Остальные решения можно отменить ещё раз." : ""}`);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Решение не отменено.");
    } finally {
      setBusy(false);
    }
  }
  const run = (action: TriageKey) => {
    if (action === "help") return setHelp(value => !value);
    if (action === "undo") return void undo();
    const pair = view.current;
    if (!pair || busy) return;
    if (action === "skip") {
      hold();
      dispatch({ type: "skip", key: pairKey(pair) });
      return setSaid("Пара пропущена: она останется в очереди.");
    }
    void act([{ pair, decision: action === "confirm" ? "confirmed" : "rejected" }],
      () => action === "confirm" ? "Перевод подтверждён." : "Пара отклонена: это не перевод.");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
    const action = queue.status === "ready" ? keyAction({ key: event.key, tag: target.tagName, editable: target.isContentEditable,
      modified: event.metaKey || event.ctrlKey || event.altKey, inDialog: !!target.closest("dialog") }) : null;
    if (!action) return;
    event.preventDefault();
    run(action);
  };
  const frame = { ref: root, className: "ledger-triage", tabIndex: -1, onKeyDown };

  if (queue.status === "loading") return <div {...frame}><p role="status">Загрузка переводов…</p></div>;
  if (queue.status === "error") return <div {...frame}>
    <Notice tone="error">Переводы не прочитаны: {queue.message}</Notice>
    <div><Button rank="secondary" onClick={retry}>Повторить</Button></div>
  </div>;

  const hint = (action: TriageKey) => <kbd aria-hidden="true">{triageKeys.find(row => row.action === action)!.keys}</kbd>;
  const current = view.current;
  return <div {...frame}>
    <section className="ledger-triage-main" aria-label="Разбор переводов">
      <header className="ledger-triage-head">
        <h2>Переводы между своими счетами</h2>
        {view.total > 0 && <p className="ledger-triage-progress">{current ? `${String(view.position)} из ${String(view.total)}` : `Пройдено ${String(view.total)}`}</p>}
      </header>
      <p className="ledger-triage-muted">Подтверждённый перевод не доход и не расход и не ждёт сверки. Ledger сам ничего не подтверждает.</p>
      {current ? <article className="ledger-triage-card" key={pairKey(current)} aria-label="Пара к решению">
        <dl className="ledger-triage-sides">
          <Side label="Списание" side={sideText(current.from, current.minor, current.currency, "debit", accountTitle)} />
          <Side label="Поступление" side={sideText(current.to, current.minor, current.currency, "credit", accountTitle)} />
        </dl>
        {current.held && <Notice tone="warning">{current.held}</Notice>}
        <div className="ledger-triage-actions">
          <Button rank="primary" disabled={busy} aria-keyshortcuts={shortcut.confirm} onClick={() => run("confirm")}>Это перевод {hint("confirm")}</Button>
          <Button rank="secondary" disabled={busy} aria-keyshortcuts={shortcut.reject} onClick={() => run("reject")}>Не перевод {hint("reject")}</Button>
          <Button rank="quiet" disabled={busy} aria-keyshortcuts={shortcut.skip} onClick={() => run("skip")}>Пропустить {hint("skip")}</Button>
        </div>
      </article>
        : pairs.length > 0 ? <div className="ledger-triage-card" aria-label="Пропущенные пары">
          <p>Остались только пропущенные: {pairsText(view.skipped)}.</p>
          <div className="ledger-triage-actions"><Button rank="primary" onClick={() => dispatch({ type: "again" })}>Пройти пропущенные</Button></div>
        </div>
        : <div className="ledger-triage-card" aria-label="Очередь пуста">
          <p>{view.total > 0 ? "Все пары разобраны." : "Переводов к разбору нет."}</p>
          <p className="ledger-triage-muted">Новые пары появятся после загрузки выписки или синхронизации ZenMoney.</p>
          <div className="ledger-triage-actions"><Button rank="secondary" onClick={openQueue}>К очереди</Button></div>
        </div>}
      <p className="ledger-triage-said" role="status">{said}</p>
      {problem && <Notice tone="error">{problem}</Notice>}
    </section>
    <aside className="ledger-triage-side-column" aria-label="Проход">
      {plain.length > 1 && <section className="ledger-triage-block" aria-label="Очевидные пары">
        <h3>Очевидные пары</h3>
        <p className="ledger-triage-muted">Сумма и день списания и поступления совпадают: {pairsText(plain.length)}.</p>
        <div><Button rank="secondary" disabled={busy} onClick={() => setTogether(true)}>Показать и подтвердить вместе</Button></div>
      </section>}
      <section className="ledger-triage-block" aria-label="Последнее решение">
        <h3>Последнее решение</h3>
        {view.last ? <>
          <p>{view.last.length === 1
            ? `${view.last[0].decision === "confirmed" ? "Подтверждён перевод" : "Отклонена пара"} на ${amount(view.last[0].pair.minor, view.last[0].pair.currency)}.`
            : `Подтверждено вместе: ${transfersText(view.last.length)}.`}</p>
          <div><Button rank="secondary" disabled={busy} aria-keyshortcuts={shortcut.undo} onClick={() => run("undo")}>Отменить {hint("undo")}</Button></div>
        </> : <p className="ledger-triage-muted">В этом проходе решений ещё не было.</p>}
      </section>
      <section className="ledger-triage-block ledger-triage-keys-block" aria-label="Клавиши">
        <h3>Клавиши</h3>
        <div><Button rank="quiet" aria-expanded={help} onClick={() => setHelp(value => !value)}>{help ? "Скрыть" : "Показать"} {hint("help")}</Button></div>
        {help && <dl className="ledger-triage-keys">{triageKeys.map(row => <div key={row.action}><dt><kbd>{row.keys}</kbd></dt><dd>{row.label}</dd></div>)}</dl>}
      </section>
    </aside>
    {together && <ConfirmDialog title="Подтвердить очевидные пары" confirm={`Подтвердить ${transfersText(plain.length)}`} busy={busy}
      onCancel={() => { hold(); setTogether(false); }} onConfirm={() => {
        void act(plain.map(pair => ({ pair, decision: "confirmed" as const })), done => `Подтверждено вместе: ${transfersText(done)}.`).finally(() => setTogether(false));
      }}>
      <p>У каждой пары сумма и день списания и поступления совпадают. Отменить можно одним действием.</p>
      <div className="ledger-triage-list" role="region" aria-label="Пары к подтверждению" tabIndex={0} data-dialog-scroll>
        <ul>{plain.map(pair => <li key={pairKey(pair)}>
          <span>{accountTitle(pair.from.account)} → {accountTitle(pair.to.account)}</span>
          <span className="ledger-triage-list-sum">{amount(pair.minor, pair.currency)}</span>
          <span className="ledger-triage-muted">{sideText(pair.from, pair.minor, pair.currency, "debit", accountTitle).day}</span>
        </li>)}</ul>
      </div>
    </ConfirmDialog>}
  </div>;
}
