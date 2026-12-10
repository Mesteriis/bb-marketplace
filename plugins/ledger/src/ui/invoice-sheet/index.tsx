// «Новый счёт» (the prototype's `04-invoice-editor.png` and `05-invoice-preview.png`): a modal sheet at the right edge that
// drafts an invoice with the form of «Счета», shows the saved draft as a document and issues it on the owner's click.
// The steps are the ones «Счета» has; the sheet only puts them in one place reachable from any screen.
import { useEffect, useId, useRef, useState } from "react";
import type { InvoiceView, ManualInvoiceFields } from "../../core/invoices/model.ts";
import { Button } from "../kit/button.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Field } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { InvoiceForm } from "../settlements/invoice-form.tsx";
import "../settlements/settlements.css";
import { pickContract, previewDocument, type SheetContract } from "./model.ts";
import "./invoice-sheet.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export interface SheetPreview { invoice: InvoiceView; token: string; warnings: string[]; nextReference: string | null }
export interface InvoiceSheetProps {
  contracts: Resource<readonly SheetContract[]>;
  /** The contract of the workspace's context, chosen at opening when the sheet offers it. */
  initial?: string;
  /** The client of the workspace's context: its first contract is chosen when none is named. */
  client?: string;
  /** Ledger's day: a new invoice is dated by it until the owner says otherwise. */
  today: string;
  /** Saves the draft: a new one, or the one the sheet saved before («Назад»). */
  onDraft(contract: SheetContract, fields: ManualInvoiceFields, saved?: InvoiceView): Promise<InvoiceView>;
  onPreview(contract: SheetContract, invoice: InvoiceView): Promise<SheetPreview>;
  onIssue(invoice: InvoiceView, token: string, acceptWarnings: boolean): Promise<InvoiceView>;
  onOpenInvoices(contract: SheetContract): void;
  /** `changed` — a draft was saved or an invoice issued: the screen under the sheet reads anew. */
  onClose(changed: boolean): void;
}

export function InvoiceSheet({ contracts, initial, client, today, onDraft, onPreview, onIssue, onOpenInvoices, onClose }: InvoiceSheetProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [chosen, setChosen] = useState(initial ?? "");
  const [step, setStep] = useState<"form" | "preview" | "done">("form");
  const [saved, setSaved] = useState<InvoiceView>();
  const [preview, setPreview] = useState<SheetPreview>();
  const [issued, setIssued] = useState<InvoiceView>();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The focus returns where it was before the sheet opened: to «Новый счёт».
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    return () => {
      element?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const options = contracts.status === "ready" ? contracts.value : [];
  const contract = pickContract(options, chosen, client);
  // Fields typed and not saved yet: the sheet asks before it closes — Escape over any screen is pressed by chance.
  const typed = useRef(false);
  const [leaving, setLeaving] = useState<() => void>();
  const leave = (then: () => void) => {
    if (busy) return;
    if (step === "form" && typed.current) setLeaving(() => then);
    else then();
  };
  const close = () => leave(() => onClose(Boolean(saved)));
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  const title = step === "form" ? "Новый счёт" : step === "preview" ? "Предпросмотр счёта" : "Счёт выпущен";
  const paper = preview && previewDocument(preview.invoice, preview.nextReference);

  return <><dialog ref={dialog} className="ledger-sheet" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close(); }}>
    <header className="ledger-sheet-head">
      <h2 id={titleId}>{title}</h2>
      <Button rank="quiet" disabled={busy} onClick={close}>Закрыть</Button>
    </header>
    <div className="ledger-sheet-body">
      {error && <p className="ledger-field-error" role="alert">{error}</p>}
      {step === "form" && (contracts.status === "loading" ? <p role="status">Загрузка договоров…</p>
        : contracts.status === "error" ? <p role="alert">{contracts.message}</p>
        : !options.length ? <Notice tone="warning">Нет договора autónomo с расчётным счётом: счёт выставляется по такому договору. Заведите его в «Договорах».</Notice>
        : <>
          <Field label="Клиент / договор" hint={saved ? "Черновик сохранён по этому договору" : undefined}>{control =>
            <select {...control} value={contract?.contractId ?? ""} disabled={busy || Boolean(saved)} onChange={event => setChosen(event.target.value)}>
              {!contract && <option value="">Выберите договор</option>}
              {options.map(row => <option key={row.contractId} value={row.contractId}>{row.label}</option>)}
            </select>}</Field>
          {contract && <p className="ledger-sheet-note">Счёт из закрытого месяца создаётся в разделе «Счета».{" "}
            <button type="button" className="ledger-text-link" disabled={busy} onClick={() => leave(() => { onOpenInvoices(contract); onClose(Boolean(saved)); })}>Открыть «Счета»</button></p>}
          {contract && <div onInput={() => { typed.current = true; }} onChange={() => { typed.current = true; }}><InvoiceForm key={`${contract.contractId}:${saved?.revision ?? 0}`} clientId={contract.clientId} contractId={contract.contractId}
            currency={contract.currency} busy={busy} draft={saved} today={today} submitLabel="Предпросмотр" cancelLabel="Отмена" onCancel={close}
            onSave={fields => void run(async () => {
              // Ledger previews a saved draft: «Предпросмотр» saves it first — anew, or over the one saved before «Назад».
              const draft = await onDraft(contract, fields, saved);
              typed.current = false;
              setSaved(draft);
              setPreview(await onPreview(contract, draft));
              setAccepted(false);
              setStep("preview");
            })} /></div>}
        </>)}
      {step === "preview" && contract && paper && preview && <>
        <article className="ledger-sheet-document" aria-label="Предварительный документ">
          <p className="ledger-sheet-note">Предварительный документ · {paper.day}</p>
          <p className="ledger-sheet-number">{paper.number}</p>
          <p className="ledger-sheet-client">{contract.label}</p>
          <table className="ledger-sheet-lines">
            <caption className="ledger-visually-hidden">Строки счёта</caption>
            <thead><tr><th scope="col">Услуга</th><th scope="col">Кол.</th><th scope="col">Цена</th><th scope="col">Сумма</th></tr></thead>
            <tbody>{paper.rows.map((row, index) => <tr key={index}><td>{row.description}</td><td>{row.quantity}</td><td>{row.price}</td><td>{row.sum}</td></tr>)}</tbody>
          </table>
          {paper.totals.length > 0 && <dl className="ledger-sheet-totals">{paper.totals.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
          <p className="ledger-sheet-sum"><span>Итого</span><strong className="ledger-sheet-total">{paper.total}</strong></p>
        </article>
        <p className="ledger-sheet-note">После выпуска реквизиты, строки и итог не меняются; исправление — только аннулированием.</p>
        {preview.warnings.map(warning => <Notice key={warning} tone="warning">{warning}</Notice>)}
        {preview.warnings.length > 0 && <label className="ledger-check"><input type="checkbox" checked={accepted} disabled={busy}
          onChange={event => setAccepted(event.target.checked)} /> Выпустить с учётом предупреждений</label>}
      </>}
      {step === "done" && contract && issued && <>
        <p role="status" className="ledger-sheet-done">Счёт {issued.reference ?? issued.number} выпущен.</p>
        <p className="ledger-sheet-note">Он проведён во взаиморасчётах; печать и документы к нему — в разделе «Счета».</p>
      </>}
    </div>
    {step === "preview" && saved && preview && <footer className="ledger-sheet-foot">
      <Button rank="quiet" disabled={busy} onClick={() => setStep("form")}>Назад</Button>
      <Button rank="secondary" disabled={busy} onClick={close}>Сохранить черновик</Button>
      <Button rank="primary" disabled={busy || (preview.warnings.length > 0 && !accepted)} onClick={() => void run(async () => {
        setIssued(await onIssue(saved, preview.token, accepted));
        setStep("done");
      })}>Выпустить счёт</Button>
    </footer>}
    {step === "done" && contract && <footer className="ledger-sheet-foot">
      <Button rank="quiet" onClick={close}>Закрыть</Button>
      <Button rank="primary" onClick={() => { onOpenInvoices(contract); onClose(true); }}>Открыть в «Счетах»</Button>
    </footer>}
  </dialog>
  {leaving && <ConfirmDialog title="Счёт не сохранён" confirm="Закрыть без сохранения" onCancel={() => setLeaving(undefined)}
    onConfirm={() => { setLeaving(undefined); typed.current = false; leaving(); }}>
    <p>{saved ? "Правки после последнего предпросмотра не сохранены: черновик останется прежним. Закрыть панель без сохранения?"
      : "Введённые данные счёта не сохранены. Закрыть панель без сохранения?"}</p>
  </ConfirmDialog>}</>;
}
