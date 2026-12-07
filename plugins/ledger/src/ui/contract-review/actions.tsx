// Quick actions on a lifecycle card: «Расторгнуть договор», «Продлить» or «Отказаться от продления», «Изменить условия».
// The button opens a short form (date, ground — only those the contract gives — and a comment); Ledger shows the deadlines
// it computed before anything is asked of a model. The card then shows its latest package: в очереди / готовится / готов /
// проверен / ошибка, the package itself and its files. Nothing is sent and nothing is signed.
import { useCallback, useEffect, useState } from "react";
import { actionLabels, cardAction, type ActionDeadlines, type ActionKind } from "../../core/contract-review/actions.ts";
import type { LifecyclePart, StoredLifecycle } from "../../core/contract-review/lifecycle.ts";
import type { ActionForm } from "../../core/contract-review/package.ts";
import type { PackageRunView, PackageView } from "../../core/contract-review/package-run.ts";
import { packageSections, shownDay } from "../../core/contract-review/package-view.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import type { ReviewExport } from "./index.tsx";
import { download } from "./parts.tsx";

export type ActionItem = { run: PackageRunView; package: PackageView | null };
export type ContractActionsPort = {
  view(contractId: string, signal?: AbortSignal): Promise<{ items: ActionItem[] }>;
  preview(contractId: string, assessmentId: string, form: ActionForm): Promise<{ deadlines: ActionDeadlines; grounds: { kind: NonNullable<ActionForm["ground"]>; label: string }[] }>;
  start(contractId: string, assessmentId: string, form: ActionForm): Promise<{ created: boolean }>;
  exportPackage(contractId: string, packageId: string, format: "docx" | "pdf" | "zip"): Promise<ReviewExport>;
};

const pollMs = 5000;
const open = new Set<PackageRunView["state"]>(["queued", "preparing"]);

/** The packages of a contract, asked again while one is at work. */
export function useContractActions(port: ContractActionsPort | undefined, contractId: string) {
  const [items, setItems] = useState<ActionItem[]>([]);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload(count => count + 1), []);
  useEffect(() => {
    if (!port) return;
    const controller = new AbortController();
    port.view(contractId, controller.signal).then(value => { if (!controller.signal.aborted) setItems(value.items); }, () => undefined);
    return () => controller.abort();
  }, [port, contractId, reload]);
  const working = items.some(item => open.has(item.run.state) || item.run.status === "reviewing");
  useEffect(() => {
    if (!working) return;
    const timer = setTimeout(refresh, pollMs);
    return () => clearTimeout(timer);
  }, [working, items, refresh]);
  return { items, refresh };
}

function DeadlineLines({ deadlines }: { deadlines: ActionDeadlines }) {
  return <>
    <dl className="ledger-review-lines">
      <div><dt>Последний день отправки уведомления</dt><dd>{shownDay(deadlines.lastSendDay)}</dd></div>
      <div><dt>Ближайшая допустимая дата</dt><dd>{shownDay(deadlines.earliestDate)}</dd></div>
    </dl>
    {deadlines.compliant === false && <Notice tone="warning" label="Срок не соблюдается">{deadlines.notes[0]}</Notice>}
    {deadlines.notes.filter((_, index) => deadlines.compliant !== false || index > 0).map((text, index) => <p key={index} className="ledger-review-muted">{text}</p>)}
  </>;
}

function ActionFormDialog({ kind, contractId, assessmentId, port, onDone, onCancel }: { kind: ActionKind; contractId: string; assessmentId: string;
  port: ContractActionsPort; onDone(text: string): void; onCancel(): void }) {
  const [date, setDate] = useState<string>();
  const [ground, setGround] = useState<ActionForm["ground"]>(null);
  const [comment, setComment] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<ContractActionsPort["preview"]>>>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const form = (day: string): ActionForm => ({ kind, date: day, ground: kind === "terminate" ? ground : null, comment: comment.trim() });
  // The grounds come with the first preview; until a date is chosen the form asks for one.
  useEffect(() => {
    if (!date) return;
    let live = true;
    port.preview(contractId, assessmentId, form(date)).then(value => {
      if (!live) return;
      setPreview(value);
      setError(undefined);
      if (kind === "terminate" && !value.grounds.some(row => row.kind === ground)) setGround(value.grounds[0]?.kind ?? null);
    }, (failure: unknown) => live && setError(failure instanceof Error ? failure.message : "Срок не рассчитан."));
    return () => { live = false; };
  }, [date, ground]); // eslint-disable-line react-hooks/exhaustive-deps
  return <ConfirmDialog title={actionLabels[kind]} confirm="Подготовить комплект" busy={busy} canConfirm={!!date && !!preview && !error}
    onCancel={onCancel} onConfirm={() => {
      if (!date) return;
      setBusy(true);
      port.start(contractId, assessmentId, form(date)).then(answer => onDone(answer.created
        ? "Комплект поставлен в очередь. Ledger ничего не отправляет и не подписывает."
        : "Комплект с этими данными уже есть: открыт он."), (failure: unknown) => {
        setError(failure instanceof Error ? failure.message : "Комплект не поставлен в очередь.");
        setBusy(false);
      });
    }}>
    <div className="ledger-review-form">
      <DateField label={kind === "amend" ? "Дата вступления изменений" : kind === "terminate" ? "Дата расторжения" : "Дата"} onChange={setDate} />
      {kind === "terminate" && preview && <Field label="Основание">{control => <select {...control} value={ground ?? ""}
        onChange={event => setGround(event.target.value as NonNullable<ActionForm["ground"]>)}>
        {preview.grounds.map(row => <option key={row.kind} value={row.kind}>{row.label}</option>)}</select>}</Field>}
      <Field label="Комментарий" hint={kind === "amend" ? "Что изменить, если этого нет в принятых правках протокола." : "Необязательно."}>
        {control => <textarea {...control} rows={3} maxLength={2000} value={comment} onChange={event => setComment(event.target.value)} />}</Field>
      {preview && <DeadlineLines deadlines={preview.deadlines} />}
      {error && <Notice tone="error">{error}</Notice>}
      <p className="ledger-review-muted">Сроки считает Ledger по договору, без модели. Комплект — черновики: ничего не отправляется и не подписывается.</p>
    </div>
  </ConfirmDialog>;
}

function PackageBody({ value }: { value: PackageView }) {
  return <>{packageSections(value, value.verdicts).map(section => <div key={section.title} className="ledger-review-package-part">
    <h4>{section.title}</h4>
    {section.rows.map((row, index) => <div key={index}>{row.label && <strong>{row.label}</strong>}<p className="ledger-review-text">{row.value}</p></div>)}
  </div>)}</>;
}

/** The action of a lifecycle card and its latest package. */
export function ActionCard({ part, section, assessmentId, contractId, items, port, canEdit, onChanged }: { part: LifecyclePart; section: StoredLifecycle;
  assessmentId: string; contractId: string; items: readonly ActionItem[]; port: ContractActionsPort; canEdit: boolean; onChanged(): void }) {
  const kind = cardAction(part, section);
  const [form, setForm] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  const latest = items.find(item => item.run.form.kind === kind);
  const exportAs = (format: "docx" | "pdf" | "zip") => latest?.package && port.exportPackage(contractId, latest.package.id, format)
    .then(download, (failure: unknown) => setMessage({ tone: "error", text: failure instanceof Error ? failure.message : "Файл не выгружен." }));
  return <div className="ledger-review-action" aria-label={`Действие: ${actionLabels[kind]}`} role="group">
    {canEdit && <div className="ledger-review-actions"><Button rank="secondary" onClick={() => setForm(true)}>{actionLabels[kind]}</Button></div>}
    {form && <ActionFormDialog kind={kind} contractId={contractId} assessmentId={assessmentId} port={port} onCancel={() => setForm(false)}
      onDone={text => { setForm(false); setMessage({ tone: "info", text }); onChanged(); }} />}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {latest && <div className="ledger-review-status" data-tone={latest.run.state === "error" ? "error" : "info"} role="status">
      <strong>{latest.run.title} · {latest.run.stateLabel}</strong>
      <span>Дата {shownDay(latest.run.form.date)} · отправить не позже {shownDay(latest.run.deadlines.lastSendDay)}{latest.package ? ` · версия ${latest.package.version}` : ""}</span>
      {latest.run.notes.length > 0 && <span className="ledger-review-muted">{latest.run.notes.join(" ")}</span>}
    </div>}
    {latest?.package && <Disclosure label="Открыть комплект">
      <div className="ledger-review-actions">
        <Button rank="secondary" onClick={() => void exportAs("docx")}>Документ DOCX</Button>
        <Button rank="secondary" onClick={() => void exportAs("pdf")}>Документ PDF</Button>
        <Button rank="secondary" onClick={() => void exportAs("zip")}>Комплект ZIP</Button>
      </div>
      <PackageBody value={latest.package} />
    </Disclosure>}
  </div>;
}
