import { useState } from "react";
import type { OpportunityLists, OpportunityView } from "../../core/radar/opportunity-contract.ts";
import { opportunityActionLabels, type OpportunityAction } from "../../core/radar/opportunity-flow.ts";
import { oneOffMissed } from "../../core/radar/opportunity-window.ts";
import { declineLabels, declineScopeLabels, type DeclineReason, type DeclineScope } from "../../core/radar/opportunity.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { momentText } from "./model.ts";
import { GapsNotice } from "./profile.tsx";
import { beneficiaryLabels, kindLabels, matchLabels, matchMarks, matchSummary, nextText, stateText, windowText } from "./opportunity-model.ts";

export interface OpportunityActions {
  /** Resolves with the server's warning (filed after the window), if any. */
  decideOpportunity(id: string, decision: OpportunityAction, until: string | null, reason: DeclineReason | null, note: string | null,
    scope: DeclineScope | null, filedOn: string | null): Promise<string | null>;
  checkDocument(id: string, index: number, done: boolean): Promise<void>;
}
export type Loaded<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

/** «Возможности»: the queue, in work, missed and decided, and the search started by hand. */
export function OpportunitiesTab({ lists, actions, run, active, configured, gaps }: { lists: Loaded<OpportunityLists>; actions: OpportunityActions;
  run(): Promise<void>; active: boolean; configured: boolean;
  /** Key facts the profile lacks (the questionnaire's view); empty — none or not loaded. */
  gaps: readonly string[] }) {
  const action = useAction();
  return <div className="ledger-radar-block">
    <Notice label="Ledger ничего не подаёт">Ledger ничего не подаёт и не применяет автоматически: заявки подаёте вы, расчёты не меняются.</Notice>
    <GapsNotice gaps={gaps} />
    <div className="ledger-radar-actions">
      <Button rank="primary" disabled={action.busy || active || !configured}
        onClick={() => void action.run(async () => { await run(); return "Поиск запущен."; })}>Запустить поиск сейчас</Button>
      {active && <span className="ledger-radar-muted">Поиск идёт.</span>}
      {!configured && <span className="ledger-radar-muted">Укажите проект BB в настройках («Запуски и источники»).</span>}
    </div>
    {action.feedback}
    {lists.status === "loading" && <p role="status">Загрузка возможностей…</p>}
    {lists.status === "error" && <Notice tone="error">{lists.message}</Notice>}
    {lists.status === "ready" && <>
      <section className="ledger-radar-block" aria-label="Очередь возможностей">
        <h2>Очередь</h2>
        {lists.value.queue.length ? lists.value.queue.map(view => <OpportunityCard key={view.opportunity.id} view={view} actions={actions} />)
          : <EmptyState>Новых подтверждённых возможностей нет.</EmptyState>}
      </section>
      {lists.value.inProgress.length > 0 && <section className="ledger-radar-block" aria-label="В работе">
        <h2>В работе</h2>
        {lists.value.inProgress.map(view => <OpportunityCard key={view.opportunity.id} view={view} actions={actions} />)}
      </section>}
      {lists.value.missed.length > 0 && <Disclosure label={`Упущенные: ${lists.value.missed.length}`}>
        <div className="ledger-radar-block">{lists.value.missed.map(view => <OpportunityCard key={view.opportunity.id} view={view} actions={actions} />)}</div>
      </Disclosure>}
      {lists.value.decided.length > 0 && <Disclosure label={`Решённые: ${lists.value.decided.length}`}>
        <div className="ledger-radar-block">{lists.value.decided.map(view => <OpportunityCard key={view.opportunity.id} view={view} actions={actions} />)}</div>
      </Disclosure>}
    </>}
  </div>;
}

const reasons = Object.entries(declineLabels) as [DeclineReason, string][];

/** One opportunity: what it gives and to whom, each condition against the profile, the window, the documents, the sources
 * with the verifier's word, and the owner's actions. */
export function OpportunityCard({ view, actions }: { view: OpportunityView; actions: OpportunityActions }) {
  const { opportunity: row } = view;
  const [open, setOpen] = useState<"dismiss" | "snooze" | "filed" | null>(null);
  const [scope, setScope] = useState<DeclineScope>("this_time");
  const [filedOn, setFiledOn] = useState<string>();
  const [until, setUntil] = useState<string>();
  const [reason, setReason] = useState<DeclineReason | "">("");
  const [note, setNote] = useState("");
  const action = useAction();
  const verdict = view.verdicts.at(-1)?.verdict ?? null;
  const decide = (decision: OpportunityAction, day: string | null = null, why: DeclineReason | null = null, text: string | null = null,
    kind: DeclineScope | null = null, filed: string | null = null) =>
    void action.run(async () => {
      const warning = await actions.decideOpportunity(row.id, decision, day, why, text, kind, filed);
      setOpen(null);
      return warning ?? undefined;
    });
  const opens = (id: OpportunityAction) => id === "dismiss" || id === "snooze" || (id === "filed" && view.place === "missed");
  const last = row.decisions.at(-1);
  return <article className="ledger-radar-finding" aria-label={row.title}>
    <header className="ledger-radar-head">
      <h3>{row.title}</h3>
      <p className="ledger-radar-muted">{kindLabels[row.kind]} · {beneficiaryLabels[row.beneficiary]} · {row.program}, {row.period}</p>
    </header>
    <p className="ledger-radar-summary">{row.summary}</p>
    {view.recheck && <Notice tone="warning" label="Окно скоро откроется">Окно скоро откроется: перепроверить условия. Программа уйдёт
      в следующий поиск на перепроверку.</Notice>}
    {row.missingConditions.length > 0 && <Notice tone="warning" label="Условия перечислены не полностью">
      Условия перечислены не полностью: {row.missingConditions.join("; ")}. Проверьте их сами — по профилю это не «подходит».</Notice>}
    <dl className="ledger-radar-lines">
      <div><dt>Окно подачи</dt><dd>{windowText(row.window)}</dd></div>
      {(view.place === "missed" || view.recheck) && <div><dt>Срок прошёл</dt><dd>{view.next === null && oneOffMissed(row) ? "Разовая, следующего окна нет"
        : nextText(view.next)}</dd></div>}
      {row.state === "filed" && row.filedFor && <div><dt>Подано на</dt><dd>период {row.filedFor.period}, окно {windowText(row.filedFor.window)}</dd></div>}
      <div><dt>Выгода</dt><dd>{row.benefit.minor !== null ? <><span className="ledger-radar-amount">{amount(row.benefit.minor, "EUR")}</span>
        {" "}— оценка агента, Ledger не проверял · </> : "не оценено · "}{row.benefit.text}</dd></div>
      <div><dt>Условия</dt><dd>{matchSummary[view.match]}</dd></div>
      {row.applyUrl && <div><dt>Подача</dt><dd><a href={row.applyUrl} target="_blank" rel="noreferrer noopener">{new URL(row.applyUrl).hostname}</a></dd></div>}
      {(view.place === "decided" || view.place === "missed") && last && <div><dt>Решение</dt><dd>{stateText[last.state]}
        {last.reason ? ` — ${declineLabels[last.reason]}` : ""}{last.until ? ` до ${formatDay(last.until)}` : ""} · {momentText(last.at)}</dd></div>}
    </dl>
    <ul className="ledger-radar-conditions" aria-label="Условия">
      {row.conditions.map((condition, index) => {
        const match = view.matches[index];
        const checked = verdict?.conditions.find(item => item.index === index);
        return <li key={index} data-match={match.status}>
          <span className="ledger-radar-mark" aria-hidden="true">{matchMarks[match.status]}</span>
          <span>{condition.text} — {matchLabels[match.status]}{match.missing ? `: ${match.missing}` : ""}
            {checked?.note ? <span className="ledger-radar-muted"> · проверяющий: {checked.note}</span> : null}</span>
        </li>;
      })}
    </ul>
    {row.documents.length > 0 && (view.place === "in_progress"
      ? <fieldset className="ledger-radar-checklist"><legend>Документы</legend>
        {row.documents.map((document, index) => <label key={index}>
          <input type="checkbox" checked={row.checklist[index] ?? false} disabled={action.busy}
            onChange={event => void action.run(() => actions.checkDocument(row.id, index, event.target.checked))} />
          {document}
        </label>)}
      </fieldset>
      : <div className="ledger-radar-block"><p className="ledger-radar-muted">Документы</p>
        <ul className="ledger-radar-list">{row.documents.map((document, index) => <li key={index}>{document}</li>)}</ul></div>)}
    <Disclosure label={`Источники и проверка: ${row.sources.length}`}>
      <ul className="ledger-radar-sources">
        {row.sources.map(source => {
          const own = verdict?.sources.filter(item => item.url === source.url).at(-1);
          return <li key={source.url}>
            <a href={source.url} target="_blank" rel="noreferrer noopener">{source.authority} · {source.publicationId}</a>
            <span className="ledger-radar-muted"> · {formatDay(source.publishedOn)}</span>
            <blockquote>{source.quote}</blockquote>
            <p className="ledger-radar-muted">{own ? `Проверяющий: ${own.opened ? "открыл" : "не открыл"}, ${own.confirms ? "подтверждает" : "не подтверждает"}${
              own.note ? ` — ${own.note}` : ""}` : "Проверяющий подтвердил по другому источнику."}</p>
          </li>;
        })}
      </ul>
    </Disclosure>
    {view.actions.length > 0 && <div className="ledger-radar-actions">
      {view.actions.map(id => <Button key={id} rank={id === "take" || id === "filed" ? "primary" : "secondary"} disabled={action.busy}
        aria-expanded={opens(id) ? open === id : undefined}
        onClick={() => opens(id) ? setOpen(current => current === id ? null : id as "dismiss" | "snooze" | "filed") : decide(id)}>
        {opportunityActionLabels[id]}</Button>)}
    </div>}
    {open === "snooze" && <div className="ledger-radar-snooze">
      <Field label="Отложить до">{control => <DateField {...control} onChange={setUntil} />}</Field>
      <Button disabled={action.busy || !until} onClick={() => decide("snooze", until ?? null)}>Отложить</Button>
    </div>}
    {open === "filed" && <div className="ledger-radar-snooze">
      <Field label="Дата подачи" hint="Окно уже закрыто: Ledger отметит подачу и предупредит">{control => <DateField {...control} onChange={setFiledOn} />}</Field>
      <Button disabled={action.busy || !filedOn} onClick={() => decide("filed", null, null, null, null, filedOn ?? null)}>Подано</Button>
    </div>}
    {open === "dismiss" && <form className="ledger-radar-snooze" aria-label={`Не подходит: ${row.title}`} onSubmit={event => {
      event.preventDefault();
      if (reason) decide("dismiss", null, reason, note.trim() || null, scope);
    }}>
      <Field label="Не подходит">{control => <select {...control} value={scope} onChange={event => setScope(event.target.value as DeclineScope)}>
        {(Object.entries(declineScopeLabels) as [DeclineScope, string][]).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>}</Field>
      <Field label="Причина" hint="Уйдёт в следующий поиск без вашей заметки">{control => <select {...control} value={reason}
        onChange={event => setReason(event.target.value as DeclineReason | "")}>
        <option value="">выберите</option>
        {reasons.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>}</Field>
      <Field label="Заметка для себя">{control => <input {...control} value={note} maxLength={500} onChange={event => setNote(event.target.value)} />}</Field>
      <Button type="submit" disabled={action.busy || !reason}>Не подходит</Button>
    </form>}
    {action.feedback}
  </article>;
}
