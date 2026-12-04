// «Сверить наличные»: the balance on a day → what was spent since the last count → its split over categories.
import { useState } from "react";
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { parseSum, sumInput } from "./model.ts";

export type CountPreview = {
  previous: { on: string; minor: string } | null; opening: boolean; inMinor: string; outMinor: string; spentMinor: string;
  pending: number; token: string; currency: string; recount: boolean;
  pendingOperations: { account: string; id: string; date: string; minor: string; description: string }[];
};
export interface CashActions {
  previewCount(wallet: string, on: string, minor: string): Promise<CountPreview>;
  applyCount(input: { wallet: string; on: string; minor: string; confirmation: string;
    lines: { category: string | null; minor: string }[]; explanation?: string }): Promise<void>;
}
type Wallet = BudgetMonthView["ES"]["cash"]["wallets"][number];
type Line = { category: string; text: string };

const failure = (error: unknown) => error instanceof Error ? error.message : String(error);

export function CashCountDialog({ wallet, today, categories, actions, onClose }: {
  wallet: Wallet; today: string; categories: BudgetMonthView["categories"]; actions: CashActions; onClose(): void;
}) {
  // «Пересчитать сверку»: the stale count's own day.
  const [on, setOn] = useState<string | undefined>(wallet.staleOn ?? today);
  const [balance, setBalance] = useState("");
  const [preview, setPreview] = useState<CountPreview | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [explanation, setExplanation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const expenses = categories.filter(row => row.type === "expense" && !row.hidden);
  const balanceMinor = parseSum(balance, true);
  const spent = preview ? BigInt(preview.spentMinor) : 0n;
  const parsed = lines.map(line => parseSum(line.text));
  const total = parsed.reduce((sum, value) => sum + BigInt(value ?? "0"), 0n);
  const ready = preview !== null && preview.pending === 0 && (spent < 0n ? explanation.trim().length > 0
    : spent === 0n || (parsed.every(Boolean) && total === spent));

  async function count() {
    if (!on || balanceMinor === null) return;
    setBusy(true);
    setError("");
    try {
      const value = await actions.previewCount(wallet.id, on, balanceMinor);
      setPreview(value);
      setLines(BigInt(value.spentMinor) > 0n ? [{ category: "", text: sumInput(value.spentMinor) }] : []);
    } catch (reason) {
      setError(failure(reason));
    } finally {
      setBusy(false);
    }
  }

  return <ConfirmDialog title={`${wallet.staleOn ? "Пересчитать сверку" : "Сверить наличные"} · ${wallet.title}`} confirm="Сохранить сверку" busy={busy} canConfirm={ready}
    onCancel={onClose} onConfirm={async () => {
      if (!preview || !on || balanceMinor === null) return;
      setBusy(true);
      setError("");
      try {
        await actions.applyCount({ wallet: wallet.id, on, minor: balanceMinor, confirmation: preview.token,
          lines: spent > 0n ? lines.map((line, index) => ({ category: line.category || null, minor: parsed[index]! })) : [],
          ...spent < 0n ? { explanation: explanation.trim() } : {} });
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">{wallet.on ? `Прошлая сверка ${formatDay(wallet.on)}: ${amount(wallet.minor ?? "0", wallet.currency)}.`
      : "Первая сверка задаёт начальный остаток."} Траты ложатся датой сверки.</p>
    <FieldGrid>
      <Field label="Дата сверки">{control => wallet.staleOn ? <DateField {...control} value={wallet.staleOn} readOnly />
        : <DateField {...control} defaultValue={today} max={today} onChange={day => { setOn(day); setPreview(null); }} />}</Field>
      <Field label={`Остаток в кошельке, ${wallet.currency === "EUR" ? "€" : "₽"}`}
        error={balance.trim() && balanceMinor === null ? "Сумма, например 120 или 120,50." : undefined}>
        {control => <input {...control} inputMode="decimal" value={balance} onChange={event => { setBalance(event.currentTarget.value); setPreview(null); }} />}
      </Field>
    </FieldGrid>
    {!preview && <div><Button rank="secondary" disabled={busy || !on || balanceMinor === null} onClick={count}>Посчитать траты</Button></div>}
    {preview && <dl className="ledger-budget-count" aria-label="Расчёт сверки">
      <div><dt>Прежний остаток</dt><dd>{preview.previous ? `${amount(preview.previous.minor, preview.currency)} на ${formatDay(preview.previous.on)}` : "—"}</dd></div>
      <div><dt>Снято со счетов</dt><dd>{amount(preview.inMinor, preview.currency)}</dd></div>
      <div><dt>Внесено на счета</dt><dd>{amount(preview.outMinor, preview.currency)}</dd></div>
      <div><dt>{spent < 0n ? "Поступило наличных" : "Потрачено наличными"}</dt>
        <dd><strong>{amount(spent < 0n ? (-spent).toString() : preview.spentMinor, preview.currency)}</strong></dd></div>
    </dl>}
    {preview?.opening && <Notice tone="info">Это начальный остаток: трат не считается.</Notice>}
    {preview && preview.pending > 0 && <Notice tone="warning">Сначала подтвердите или отклоните снятия и внесения периода — иначе деньги
      потеряются между сверками: {preview.pendingOperations.map(row => `${formatDay(row.date)} ${amount(row.minor.replace(/^-/u, ""), preview.currency)}`)
        .join(", ")}.</Notice>}
    {preview?.recount && <Notice tone="info">Новая версия сверки: прежние строки разнесения заменятся, прежняя версия сохранится в истории.</Notice>}
    {preview && spent > 0n && <>
      <p className="ledger-overview-muted">Разнесите {amount(preview.spentMinor, preview.currency)} по категориям; без категории — «Без категории».</p>
      {lines.map((line, index) => <FieldGrid key={index}>
        <Field label={`Категория ${index + 1}`}>{control => <select {...control} value={line.category}
          onChange={event => { const category = event.currentTarget.value; setLines(rows => rows.map((row, at) => at === index ? { ...row, category } : row)); }}>
          <option value="">Без категории</option>
          {expenses.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select>}</Field>
        <Field label={`Сумма ${index + 1}`} error={line.text.trim() && !parsed[index] ? "Сумма больше нуля." : undefined}>
          {control => <input {...control} inputMode="decimal" value={line.text}
            onChange={event => { const text = event.currentTarget.value; setLines(rows => rows.map((row, at) => at === index ? { ...row, text } : row)); }} />}
        </Field>
      </FieldGrid>)}
      <div className="ledger-budget-actions">
        <Button rank="quiet" disabled={lines.length >= 20} onClick={() => setLines(rows => [...rows, { category: "", text: "" }])}>Добавить строку</Button>
        {lines.length > 1 && <Button rank="quiet" onClick={() => setLines(rows => rows.slice(0, -1))}>Убрать строку</Button>}
      </div>
      {total !== spent && <Notice tone="warning">Строки: {amount(total.toString(), preview.currency)} из {amount(preview.spentMinor, preview.currency)}.</Notice>}
    </>}
    {preview && spent < 0n && <Field label="Откуда поступили наличные" hint="Обязательно: например, вернули долг.">
      {control => <input {...control} maxLength={200} value={explanation} onChange={event => setExplanation(event.currentTarget.value)} />}
    </Field>}
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}
