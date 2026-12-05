// «Предложить лимиты» and «Изменить лимит»: nothing is saved until the owner presses the button.
import { useEffect, useState } from "react";
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import { monthTitle, shiftMonth } from "../kit/dates.ts";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { parseSum, regionTitles, sumInput } from "./model.ts";

type Region = "ES" | "RU";
export type Proposal = { currency: string; months: string[]; rows: { category: string; averageMinor: string; minor: string }[];
  uncategorizedPercent: number };
export interface LimitActions {
  proposeLimits(region: Region): Promise<Proposal>;
  saveLimits(region: Region, from: string, limits: { category: string; minor: string | null }[]): Promise<void>;
}
type Categories = BudgetMonthView["categories"];

const failure = (error: unknown) => error instanceof Error ? error.message : String(error);

export function ProposalDialog({ month, region, categories, actions, onClose }: {
  month: string; region: Region; categories: Categories; actions: LimitActions; onClose(): void;
}) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    actions.proposeLimits(region).then(value => {
      if (!live) return;
      setProposal(value);
      setValues(Object.fromEntries(value.rows.map(row => [row.category, sumInput(row.minor)])));
    }, reason => live && setError(failure(reason)));
    return () => { live = false; };
  }, [region]);
  const names = new Map(categories.map(row => [row.id, row.name]));
  const parsed = proposal?.rows.map(row => ({ category: row.category, minor: values[row.category]?.trim() ? parseSum(values[row.category]) : null,
    empty: !values[row.category]?.trim() })) ?? [];
  const invalid = parsed.some(row => !row.empty && row.minor === null);
  const chosen = parsed.filter(row => row.minor !== null).map(row => ({ category: row.category, minor: row.minor }));
  return <ConfirmDialog title={`Лимиты · ${regionTitles[region]} · с ${monthTitle(month).toLocaleLowerCase("ru")}`} confirm="Сохранить лимиты" busy={busy}
    canConfirm={Boolean(proposal) && !invalid && chosen.length > 0} onCancel={onClose} onConfirm={async () => {
      setBusy(true);
      setError("");
      try {
        await actions.saveLimits(region, month, chosen);
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    {!proposal && !error && <p role="status" className="ledger-overview-muted">Считаю средние траты…</p>}
    {proposal && <p className="ledger-overview-muted">Среднее за {proposal.months.map(monthTitle).join(", ").toLocaleLowerCase("ru")}, округлено вверх
      до {region === "ES" ? "10 €" : "1 000 ₽"}. Поправьте суммы; пустое поле — без лимита. Ничего не сохранится без кнопки.</p>}
    {proposal && proposal.uncategorizedPercent > 0 && <Notice tone="warning">Лимиты занижены: {proposal.uncategorizedPercent} % трат за эти
      месяцы без категории. Разметьте операции в «Личных финансах», и предложение станет точнее.</Notice>}
    {proposal && !proposal.rows.length && <EmptyState>За три прошлых месяца трат по категориям нет.</EmptyState>}
    {proposal && proposal.rows.length > 0 && <FieldGrid>
      {proposal.rows.map(row => <Field key={row.category} label={names.get(row.category) ?? row.category}
        hint={`в среднем ${amount(row.averageMinor, proposal.currency)}`}
        error={values[row.category]?.trim() && !parseSum(values[row.category]) ? "Сумма больше нуля, например 480 или 480,50." : undefined}>
        {control => <input {...control} inputMode="decimal" value={values[row.category] ?? ""}
          onChange={event => {
            const value = event.currentTarget.value;
            setValues(current => ({ ...current, [row.category]: value }));
          }} />}
      </Field>)}
    </FieldGrid>}
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}

export function LimitDialog({ month, region, category, view, actions, onClose }: {
  month: string; region: Region; category?: string; view: BudgetMonthView; actions: LimitActions; onClose(): void;
}) {
  const own = view[region];
  const choices = view.categories.filter(row => row.type === "expense" && (!row.hidden || row.id === category));
  const current = (id: string) => own.categories.find(row => row.category === id)?.limitMinor;
  const [chosen, setChosen] = useState(category ?? choices[0]?.id ?? "");
  const [text, setText] = useState(() => { const value = current(category ?? choices[0]?.id ?? ""); return value ? sumInput(value) : ""; });
  const [from, setFrom] = useState(month);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const minor = text.trim() ? parseSum(text) : null;
  const wrong = Boolean(text.trim()) && minor === null;
  return <ConfirmDialog title={`Лимит · ${regionTitles[region]}`} confirm={text.trim() ? "Сохранить лимит" : "Снять лимит"} busy={busy}
    canConfirm={Boolean(chosen) && !wrong && (Boolean(minor) || Boolean(current(chosen)))} onCancel={onClose} onConfirm={async () => {
      setBusy(true);
      setError("");
      try {
        await actions.saveLimits(region, from, [{ category: chosen, minor }]);
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">Лимит действует с выбранного месяца до следующего изменения; прошлые месяцы не меняются.</p>
    <FieldGrid>
      <Field label="Категория">{control => <select {...control} value={chosen} disabled={Boolean(category)} onChange={event => {
        const id = event.currentTarget.value;
        setChosen(id);
        const value = current(id);
        setText(value ? sumInput(value) : "");
      }}>{choices.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>}</Field>
      <Field label={`Лимит в месяц, ${own.currency === "EUR" ? "€" : "₽"}`} hint="Пусто — снять лимит."
        error={wrong ? "Сумма больше нуля, например 600 или 600,50." : undefined}>
        {control => <input {...control} inputMode="decimal" value={text} onChange={event => setText(event.currentTarget.value)} />}
      </Field>
      <Field label="С месяца">{control => <select {...control} value={from} onChange={event => setFrom(event.currentTarget.value)}>
        {[month, shiftMonth(month, 1)].map(id => <option key={id} value={id}>{monthTitle(id)}</option>)}
      </select>}</Field>
    </FieldGrid>
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}
