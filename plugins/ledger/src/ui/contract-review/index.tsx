// The «Юридическая оценка» tab of a contract card: the run's state and the assessment's version, «Простыми словами», the
// key terms, the risks by severity with the quote and the reviewer's verdict, what is missing, what differs from Ledger,
// the protocol of disagreements with the owner's decisions and its export, the questions and the norms. A permanent plate
// says it is a model's assessment, not a legal opinion. Data and actions come through the port; nothing is applied.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  counterpartyLabels, ownerRoleLabels, reviewVerdictLabels, severityLabels, termTopicLabels,
  type AssessmentView, type ContractReviewView, type ReviewProfile, type ReviewSettings, type StoredVerdict,
} from "../../core/contract-review/contract.ts";
import { Button } from "../kit/button.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { afterSaving, disclaimer, limitations, modelSees, modelSeesAll, paragraphs, statusLabels, statusLine } from "./model.ts";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { unconfirmedNote } from "../../core/contract-review/protocol.ts";
import "./contract-review.css";

export type ReviewExport = { name: string; contentType: string; contentBase64: string };
export type ContractReviewPort = {
  view(contractId: string, signal: AbortSignal): Promise<ContractReviewView>;
  version(contractId: string, assessmentId: string): Promise<AssessmentView>;
  start(contractId: string, again: boolean): Promise<void>;
  retry(contractId: string): Promise<void>;
  saveProfile(contractId: string, profile: ReviewProfile): Promise<void>;
  decide(contractId: string, assessmentId: string, itemId: string, state: "include" | "exclude", ownerText: string | null): Promise<void>;
  markSeen(contractId: string, assessmentId: string): Promise<void>;
  exportProtocol(contractId: string, assessmentId: string, format: "pdf" | "xlsx"): Promise<ReviewExport>;
  settings(): Promise<{ settings: ReviewSettings; projects: readonly { id: string; name: string }[] }>;
  saveSettings(settings: ReviewSettings): Promise<void>;
};

/** While a run is at work the tab asks again every few seconds. */
const pollMs = 5000;
const dayOf = (at: string) => formatDay(at.slice(0, 10));

function download(file: ReviewExport) {
  const blob = new Blob([Uint8Array.from(atob(file.contentBase64), char => char.charCodeAt(0))], { type: file.contentType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Verdict({ verdict, missing }: { verdict: StoredVerdict | null; missing: boolean }) {
  if (!verdict) return <p className="ledger-review-verdict" data-verdict="none">Проверяющий: {missing ? "проверка не состоялась" : "вердикта нет"}</p>;
  return <p className="ledger-review-verdict" data-verdict={verdict.verdict}>Проверяющий: {reviewVerdictLabels[verdict.verdict]} — {verdict.note}</p>;
}

function Quote({ clause, text, unconfirmed }: { clause: string; text: string; unconfirmed?: boolean }) {
  return <blockquote className="ledger-review-quote"><span className="ledger-review-clause">Пункт {clause}{unconfirmed ? " · номер не подтверждён" : ""}</span>{text}</blockquote>;
}

function ProtocolItem({ item, busy, onDecide }: { item: AssessmentView["protocol"][number]; busy: boolean;
  onDecide(state: "include" | "exclude", ownerText: string | null): void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.own ? item.proposed : item.modelProposed);
  return <li className="ledger-review-item" data-state={item.state}>
    <div className="ledger-contract-head"><h4>Пункт {item.clause}{item.clauseUnconfirmed ? "*" : ""}</h4>
      <label className="ledger-review-switch"><input type="checkbox" checked={item.state === "include"} disabled={busy}
        onChange={event => onDecide(event.target.checked ? "include" : "exclude", item.own ? item.proposed : null)} />Включить в протокол</label></div>
    <dl className="ledger-review-lines">
      <div><dt>Редакция контрагента</dt><dd>{item.counterparty}</dd></div>
      <div><dt>{item.own ? "Ваша редакция" : "Предлагаемая редакция"}</dt><dd>{item.proposed}</dd></div>
      {item.own && <div><dt>Редакция модели</dt><dd>{item.modelProposed}</dd></div>}
      {item.proposedRu && <div><dt>Перевод</dt><dd>{item.proposedRu}</dd></div>}
      <div><dt>Обоснование</dt><dd>{item.reason}</dd></div>
    </dl>
    {item.clauseUnconfirmed && <p className="ledger-review-muted">{unconfirmedNote}</p>}
    <Verdict verdict={item.verdict} missing={false} />
    <div className="ledger-review-actions">
      <Button rank="quiet" aria-expanded={editing} disabled={busy} onClick={() => setEditing(open => !open)}>Поправить редакцию</Button>
      {item.own && <Button rank="quiet" disabled={busy} onClick={() => onDecide(item.state, null)}>Вернуть редакцию модели</Button>}
    </div>
    {editing && <form className="ledger-review-form" aria-label={`Своя редакция пункта ${item.clause}`} onSubmit={event => {
      event.preventDefault();
      onDecide(item.state, text.trim() || null);
      setEditing(false);
    }}>
      <Field label="Своя редакция (на языке договора)" wide>{control => <textarea {...control} rows={4} maxLength={3000} value={text}
        onChange={event => setText(event.target.value)} />}</Field>
      <div className="ledger-review-actions"><Button rank="secondary" type="submit" disabled={busy}>Сохранить редакцию</Button></div>
    </form>}
  </li>;
}

function Assessment({ value, busy, decide, exportAs }: { value: AssessmentView; busy: boolean;
  decide(itemId: string, state: "include" | "exclude", ownerText: string | null): void; exportAs(format: "pdf" | "xlsx"): void }) {
  const { body } = value;
  // The protocol is a document the parties sign: the plate goes to the owner here, before the download, not into it.
  const [exporting, setExporting] = useState<"pdf" | "xlsx">();
  const verdictOf = (id: string) => value.verdicts.find(row => row.itemId === id) ?? null;
  const risks = [...body.risks].sort((a, b) => ["high", "medium", "low"].indexOf(a.severity) - ["high", "medium", "low"].indexOf(b.severity));
  const included = value.protocol.filter(row => row.state === "include").length;
  return <>
    {value.reviewMissing && <Notice tone="warning">Проверка не состоялась: вердиктов независимого проверяющего нет.</Notice>}
    <section className="ledger-review-block" aria-label="Простыми словами"><h3>Простыми словами</h3>
      {paragraphs(body.summary).map((text, index) => <p key={index} className="ledger-review-text">{text}</p>)}
      <dl className="ledger-review-lines">
        {body.parties.items.map((party, index) => <div key={index}><dt>{party.role}</dt><dd>{party.label}</dd></div>)}
        <div><dt>Применимое право</dt><dd>{body.parties.law || "не указано"}</dd></div>
        <div><dt>Суд</dt><dd>{body.parties.court || "не указан"}</dd></div>
      </dl>
    </section>
    <section className="ledger-review-block" aria-label="Ключевые условия"><h3>Ключевые условия</h3>
      {body.terms.length ? <ul className="ledger-review-list">{body.terms.map(term => <li key={term.id} className="ledger-review-item">
        <h4>{termTopicLabels[term.topic]}</h4><p className="ledger-review-text">{term.said}</p><Quote clause={term.clause} text={term.quote} unconfirmed={term.clauseUnconfirmed} />
      </li>)}</ul> : <p className="ledger-review-muted">Условий не выделено.</p>}
    </section>
    <section className="ledger-review-block" aria-label="Риски"><h3>Риски</h3>
      {risks.length ? <ul className="ledger-review-list">{risks.map(risk => <li key={risk.id} className="ledger-review-item" data-severity={risk.severity}>
        <h4><span className="ledger-review-severity" data-severity={risk.severity}>{severityLabels[risk.severity]}</span> риск</h4>
        <Quote clause={risk.clause} text={risk.quote} unconfirmed={risk.clauseUnconfirmed} />
        <dl className="ledger-review-lines"><div><dt>Чем плохо</dt><dd>{risk.why}</dd></div><div><dt>Что попросить</dt><dd>{risk.ask}</dd></div></dl>
        <Verdict verdict={verdictOf(risk.id)} missing={value.reviewMissing} />
      </li>)}</ul> : <p className="ledger-review-muted">Рисков не названо.</p>}
    </section>
    <section className="ledger-review-block" aria-label="Чего не хватает"><h3>Чего не хватает</h3>
      {body.missing.length ? <ul className="ledger-review-bullets">{body.missing.map((row, index) => <li key={index}><strong>{row.what}</strong> — {row.why}</li>)}</ul>
        : <p className="ledger-review-muted">Пробелов не названо.</p>}
    </section>
    <section className="ledger-review-block" aria-label="Расходится с Ledger"><h3>Расходится с Ledger</h3>
      {value.discrepancies.length ? <ul className="ledger-review-list">{value.discrepancies.map(row => <li key={row.topic} className="ledger-review-item">
        <p className="ledger-review-text">{row.note}</p>
        <dl className="ledger-review-lines"><div><dt>В договоре</dt><dd>{row.contract}</dd></div><div><dt>В Ledger</dt><dd>{row.ledger}</dd></div></dl>
      </li>)}</ul> : <p className="ledger-review-muted">Расхождений со сроком оплаты, валютой, компенсациями и IRPF в Ledger не найдено.</p>}
      <p className="ledger-review-muted">Ledger ничего не меняет сам: поправьте договор в реестре или условия с контрагентом.</p>
    </section>
    <section className="ledger-review-block" aria-label="Протокол разногласий"><div className="ledger-contract-head"><h3>Протокол разногласий</h3>
      <div className="ledger-review-actions">
        <Button rank="secondary" disabled={busy || !included} onClick={() => setExporting("pdf")}>Выгрузить PDF</Button>
        <Button rank="secondary" disabled={busy || !included} onClick={() => setExporting("xlsx")}>Выгрузить XLSX</Button>
      </div></div>
      <p className="ledger-review-muted">В протоколе пунктов: {included} из {value.protocol.length}. Ledger ничего не отправляет контрагенту.</p>
      {exporting && <ConfirmDialog title={`Выгрузить протокол ${exporting.toUpperCase()}?`} confirm="Скачать" onCancel={() => setExporting(undefined)}
        onConfirm={() => { exportAs(exporting); setExporting(undefined); }}>
        <p>{disclaimer}</p>
        <p>Ledger ничего не отправляет контрагенту: протокол вы отправляете сами. В самом протоколе этой плашки нет — его подписывают стороны.</p>
      </ConfirmDialog>}
      {value.protocol.length ? <ol className="ledger-review-list">{value.protocol.map(item => <ProtocolItem key={item.itemId} item={item} busy={busy}
        onDecide={(state, ownerText) => decide(item.itemId, state, ownerText)} />)}</ol> : <p className="ledger-review-muted">Пунктов протокола нет.</p>}
    </section>
    <section className="ledger-review-block" aria-label="Вопросы"><h3>Вопросы</h3>
      <h4>Контрагенту</h4>
      {body.questions.counterparty.length ? <ul className="ledger-review-bullets">{body.questions.counterparty.map((row, index) => <li key={index}>{row}</li>)}</ul>
        : <p className="ledger-review-muted">Нет.</p>}
      <h4>Бухгалтеру или юристу</h4>
      {body.questions.advisor.length ? <ul className="ledger-review-bullets">{body.questions.advisor.map((row, index) => <li key={index}>{row}</li>)}</ul>
        : <p className="ledger-review-muted">Нет.</p>}
      {body.norms.length > 0 && <Disclosure label={`Нормы (${body.norms.length}) — по памяти модели`}>
        <ul className="ledger-review-bullets">{body.norms.map((row, index) => <li key={index}>{row.ref} — {row.why} <em>({row.mark})</em></li>)}</ul>
      </Disclosure>}
    </section>
  </>;
}

function SettingsForm({ port, onSaved }: { port: ContractReviewPort; onSaved(): void }) {
  const [state, setState] = useState<{ settings: ReviewSettings; projects: readonly { id: string; name: string }[] }>();
  const [savedHides, setSavedHides] = useState<boolean>();
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  useEffect(() => {
    port.settings().then(loaded => { setState(loaded); setSavedHides(loaded.settings.maskNumbers); }, (error: unknown) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "Настройки недоступны." }));
  }, [port]);
  if (!state) return message ? <Notice tone={message.tone}>{message.text}</Notice> : <p role="status">Загрузка настроек…</p>;
  const set = (patch: Partial<ReviewSettings>) => setState(current => current && { ...current, settings: { ...current.settings, ...patch } });
  return <form className="ledger-review-form" aria-label="Настройки оценки договоров" onSubmit={event => {
    event.preventDefault();
    const saving = state.settings;
    port.saveSettings(saving).then(() => { setSavedHides(saving.maskNumbers); setMessage({ tone: "info", text: "Настройки оценки сохранены." }); onSaved(); },
      (error: unknown) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "Настройки не сохранены." }));
  }}>
    <FieldGrid>
      <Field label="Проект BB для тредов">{control => <select {...control} value={state.settings.projectId ?? ""}
        onChange={event => set({ projectId: event.target.value || null })}>
        <option value="">Как у радара</option>
        {state.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>}</Field>
      <Field label="Провайдер">{control => <input {...control} value={state.settings.providerId} maxLength={80} required onChange={event => set({ providerId: event.target.value })} />}</Field>
      <Field label="Модель оценки">{control => <input {...control} value={state.settings.model} maxLength={120} required onChange={event => set({ model: event.target.value })} />}</Field>
      <Field label="Модель проверки">{control => <input {...control} value={state.settings.reviewModel} maxLength={120} required onChange={event => set({ reviewModel: event.target.value })} />}</Field>
    </FieldGrid>
    <label className="ledger-review-switch"><input type="checkbox" checked={state.settings.maskNumbers} onChange={event => set({ maskNumbers: event.target.checked })} />
      Скрывать IBAN и почту</label>
    <p className="ledger-review-muted">{state.settings.maskNumbers === savedHides ? state.settings.maskNumbers ? modelSees : modelSeesAll
      : afterSaving(state.settings.maskNumbers)}</p>
    <label className="ledger-review-switch"><input type="checkbox" checked={state.settings.showThreads} onChange={event => set({ showThreads: event.target.checked })} />
      Показывать треды оценки в списке BB</label>
    <div className="ledger-review-actions"><Button rank="secondary" type="submit">Сохранить настройки</Button></div>
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
  </form>;
}

export function ContractReview({ contractId, port, canEdit }: { contractId: string; port: ContractReviewPort; canEdit: boolean }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "ready"; value: ContractReviewView } | { status: "error"; message: string }>({ status: "loading" });
  const [shown, setShown] = useState<AssessmentView | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  const [reload, setReload] = useState(0);
  const seen = useRef(new Set<string>());
  const refresh = useCallback(() => setReload(count => count + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    port.view(contractId, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setState({ status: "ready", value });
      setShown(current => current && current.id !== value.assessment?.id ? value.versions.some(row => row.id === current.id) ? current : null : null);
    }, (error: unknown) => {
      if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : "Оценка недоступна." });
    });
    return () => controller.abort();
  }, [contractId, port, reload]);

  const view = state.status === "ready" ? state.value : null;
  const line = view && statusLine(view);
  useEffect(() => {
    if (!line?.working) return;
    const timer = setTimeout(refresh, pollMs);
    return () => clearTimeout(timer);
  }, [line?.working, view, refresh]);
  const latest = view?.assessment ?? null;
  useEffect(() => {
    if (!latest || latest.seen || seen.current.has(latest.id)) return;
    seen.current.add(latest.id);
    void port.markSeen(contractId, latest.id).catch(() => undefined);
  }, [latest, port, contractId]);

  if (state.status === "loading") return <p role="status">Загрузка оценки договора…</p>;
  if (state.status === "error") return <Notice tone="error">{state.message}</Notice>;
  const value = state.value;
  const assessment = shown ?? latest;

  function act(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(undefined);
    action().then(() => { setMessage({ tone: "info", text: success }); refresh(); },
      (error: unknown) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "Действие не выполнено." }))
      .finally(() => setBusy(false));
  }
  async function reloadShown() {
    if (shown) setShown(await port.version(contractId, shown.id));
  }

  return <section className="ledger-review" aria-label="Юридическая оценка">
    <Notice tone="warning" label="Не юридическое заключение">{disclaimer}</Notice>
    <div className="ledger-contract-head"><h3>Юридическая оценка</h3>
      {canEdit && <div className="ledger-review-actions">
        {value.actions.assess && <Button rank="primary" disabled={busy} onClick={() => act(() => port.start(contractId, false), "Оценка поставлена в очередь.")}>Оценить договор</Button>}
        {value.actions.again && <Button rank="secondary" disabled={busy} onClick={() => act(() => port.start(contractId, true), "Новая оценка поставлена в очередь; прежняя сохранится версией.")}>Оценить заново</Button>}
        {value.actions.retry && <Button rank="primary" disabled={busy} onClick={() => act(() => port.retry(contractId), "Оценка поставлена в очередь снова.")}>Повторить</Button>}
      </div>}</div>
    {line && <div className="ledger-review-status" data-tone={line.tone} role="status">
      <strong>{line.label}</strong>
      <span>{line.text}</span>
      {value.file && <span className="ledger-review-muted">Файл: {value.file.name}{assessment ? ` · версия оценки ${assessment.version} от ${dayOf(assessment.createdAt)}` : ""}</span>}
    </div>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {!value.runs.length && <Notice label="Что видит модель">{value.hidesNumbers ? modelSees : modelSeesAll}</Notice>}
    {value.versions.filter(row => !row.notAccepted).length > 1 && <Field label="Версия оценки">{control => <select {...control} value={assessment?.id ?? ""} disabled={busy}
      onChange={event => {
        const id = event.target.value;
        if (id === latest?.id) setShown(null);
        else void port.version(contractId, id).then(setShown, (error: unknown) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "Версия недоступна." }));
      }}>
      {value.versions.filter(row => !row.notAccepted).map(row => <option key={row.id} value={row.id}>Версия {row.version} · {dayOf(row.createdAt)}{row.fileName ? ` · ${row.fileName}` : ""}</option>)}
    </select>}</Field>}
    {canEdit && <Disclosure label={`Контекст для модели: ${ownerRoleLabels[value.profile.ownerRole]}, контрагент — ${counterpartyLabels[value.profile.counterpartyKind]}`}>
      <form className="ledger-review-form" aria-label="Контекст для модели" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        act(() => port.saveProfile(contractId, { ownerRole: data.get("ownerRole") as ReviewProfile["ownerRole"],
          counterpartyKind: data.get("counterpartyKind") as ReviewProfile["counterpartyKind"] }), "Контекст сохранён: он уйдёт модели при следующей оценке.");
      }}>
        <FieldGrid>
          <Field label="Ваша роль в договоре">{control => <select {...control} name="ownerRole" defaultValue={value.profile.ownerRole}>
            {Object.entries(ownerRoleLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>}</Field>
          <Field label="Контрагент">{control => <select {...control} name="counterpartyKind" defaultValue={value.profile.counterpartyKind}>
            {Object.entries(counterpartyLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>}</Field>
        </FieldGrid>
        <p className="ledger-review-muted">{value.hidesNumbers ? modelSees : modelSeesAll} Кроме текста модели уходят только эта роль, вид контрагента и ваш статус autónomo в Испании.</p>
        <div className="ledger-review-actions"><Button rank="secondary" type="submit" disabled={busy}>Сохранить контекст</Button></div>
      </form>
    </Disclosure>}
    {assessment ? <Assessment value={assessment} busy={busy || !canEdit}
      decide={(itemId, state, ownerText) => act(async () => {
        await port.decide(contractId, assessment.id, itemId, state, ownerText);
        await reloadShown();
      }, "Протокол обновлён.")}
      exportAs={format => act(async () => download(await port.exportProtocol(contractId, assessment.id, format)), "Протокол выгружен.")} />
      : value.current?.status !== "queued" && value.current?.status !== "assessing" && value.current?.status !== "reviewing" && value.file
        && <p className="ledger-review-muted">Оценки пока нет.</p>}
    {value.runs.length > 0 && <Disclosure label={`Журнал запусков (${value.runs.length})`}>
      <ul className="ledger-review-bullets">{value.runs.map(run => <li key={run.id}>
        {dayOf(run.queuedAt)} · {statusLabels[run.status]}{run.fileName ? ` · ${run.fileName}` : ""}
        {run.rejected.length > 0 && ` · отклонено элементов: ${run.rejected.length} (${run.rejected.map(row => `${row.kind === "terms" ? "условие" : row.kind === "risks" ? "риск" : "пункт протокола"} ${row.index + 1} — ${row.reason}`).join("; ")})`}
        {run.notes.length > 0 && <span className="ledger-review-muted"> · {run.notes.join(" ")}</span>}
      </li>)}</ul>
    </Disclosure>}
    <p className="ledger-review-muted">{limitations}</p>
    {canEdit && <Disclosure label="Настройки оценки договоров"><SettingsForm port={port} onSaved={refresh} /></Disclosure>}
  </section>;
}
