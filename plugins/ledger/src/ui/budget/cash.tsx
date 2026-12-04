// Cash of a region in «Бюджет»: wallets, ATM operations waiting to be called cash, «перенести все за период», the source
// of cash a wallet lacked, and opening a wallet with its savings.
import { useState } from "react";
import type { BudgetMonthView, RegionBudgetView } from "../../core/budget/contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { parseSum, sumInput } from "./model.ts";

type Region = "ES" | "RU";
type Key = { account: string; id: string };
export type BatchPreview = { wallet: string | null; withdrawals: { count: number; minor: string }; deposits: { count: number; minor: string };
  shortMinor: string; shortSince: string | null; earliest: string | null; token: string;
  /** Spending by month before and after the batch. */
  months: { month: string; beforeMinor: string; afterMinor: string }[] };
export type SourceKind = "savings" | "exchange" | "income" | "not_income";
export interface CashBlockActions {
  /** `recount` — the operation is inside the last count's period: that count is to be counted again. */
  confirmCash(operation: Key, wallet: string | null, recount?: boolean): Promise<void>;
  dismissCash(operation: Key): Promise<void>;
  previewBatch(region: Region, from?: string, through?: string): Promise<BatchPreview>;
  confirmBatch(region: Region, confirmation: string, from?: string, through?: string, recount?: boolean): Promise<void>;
  addSource(input: { wallet: string; on: string; minor: string; kind: SourceKind; category?: string; reason?: string }): Promise<void>;
  /** A wallet with its opening balance: the owner's savings on a day, not income. */
  openWallet(region: Region, opening: { on: string; minor: string; explanation: string } | null): Promise<void>;
}
type Wallet = RegionBudgetView["cash"]["wallets"][number];
type Open = { kind: "batch" } | { kind: "source"; wallet: Wallet } | { kind: "wallet" } | null;

const failure = (error: unknown) => error instanceof Error ? error.message : String(error);
const shown = 10;

export function CashBlock({ view, region, title, onCount, actions, act }: {
  view: BudgetMonthView; region: Region; title: string; onCount(wallet: string): void; actions: CashBlockActions;
  act(run: () => Promise<void>): void;
}) {
  const own = view[region];
  const [open, setOpen] = useState<Open>(null);
  const suggestions = own.cash.suggestions;
  const sums = (kind: string) => {
    const rows = suggestions.filter(row => row.kind === kind);
    return { count: rows.length, minor: rows.reduce((sum, row) => sum + BigInt(row.operation.minor.replace(/^-/u, "")), 0n).toString() };
  };
  // The last count of the suggestion's wallet when the operation is inside its period.
  const countedOn = (walletId: string | null, date: string) => {
    const found = own.cash.wallets.find(row => row.id === walletId);
    return found?.on && date <= found.on ? found.on : null;
  };
  const withdrawals = sums("withdrawal");
  const deposits = sums("deposit");
  return <>
    <h3 className="ledger-budget-subtitle">Наличные</h3>
    {own.cash.wallets.length ? <ul className="ledger-budget-rows" aria-label={`Кошельки · ${title}`}>
      {own.cash.wallets.map(wallet => <li key={wallet.id} className="ledger-budget-row">
        <div className="ledger-budget-row-main">
          <span className="ledger-budget-row-title">{wallet.title}</span>
          <small className="ledger-budget-row-detail">{wallet.on ? `остаток на ${formatDay(wallet.on)}` : "остаток не задан"}</small>
          {wallet.staleOn && <small className="ledger-budget-row-detail" data-tone="warning">Сверка {formatDay(wallet.staleOn)} устарела:
            после неё подтверждена операция её периода — пересчитайте.</small>}
          {wallet.shortMinor !== "0" && <small className="ledger-budget-row-detail" data-tone="warning">
            В кошельке не хватало {amount(wallet.shortMinor, wallet.currency)}{wallet.shortSince ? ` с ${formatDay(wallet.shortSince)}` : ""} — укажите
            источник наличных; пока это не доход.</small>}
        </div>
        <strong className="ledger-budget-sum">{wallet.minor === null ? "—" : amount(wallet.minor, wallet.currency)}</strong>
        <div className="ledger-budget-row-actions">
          {wallet.shortMinor !== "0" && <Button rank="quiet" aria-label={`Указать источник: ${wallet.title}`}
            onClick={() => setOpen({ kind: "source", wallet })}>Указать источник</Button>}
          <Button rank="quiet" aria-label={`${wallet.staleOn ? "Пересчитать сверку" : "Сверить наличные"}: ${wallet.title}`}
            onClick={() => onCount(wallet.id)}>{wallet.staleOn ? "Пересчитать сверку" : "Сверить наличные"}</Button>
        </div>
      </li>)}
    </ul> : <div className="ledger-budget-empty-action">
      <EmptyState>Кошелька нет: наличные {own.currency} не учитываются.</EmptyState>
      <Button rank="secondary" onClick={() => setOpen({ kind: "wallet" })}>Завести кошелёк {own.currency}</Button>
    </div>}
    {suggestions.length > 0 && <>
      <div className="ledger-budget-section-head">
        <p className="ledger-overview-muted">Похоже на наличные: снятий {withdrawals.count} на {amount(withdrawals.minor, own.currency)}, внесений
          {" "}{deposits.count} на {amount(deposits.minor, own.currency)}. Это переводы с кошельком, а не расходы и доходы.</p>
        <Button rank="secondary" onClick={() => setOpen({ kind: "batch" })}>
          {own.cash.wallets.length ? "Перенести все в кошелёк" : `Завести кошелёк ${own.currency} и перенести`}</Button>
      </div>
      <ul className="ledger-budget-rows" aria-label={`Снятия и внесения · ${title}`}>
        {suggestions.slice(0, shown).map(row => { const counted = countedOn(row.wallet, row.operation.date); return <li key={`${row.operation.account}:${row.operation.id}`} className="ledger-budget-row">
          <div className="ledger-budget-row-main">
            <span className="ledger-budget-row-title">{row.operation.description}</span>
            <small className="ledger-budget-row-detail">{formatDay(row.operation.date)} · {row.operation.accountTitle} · {row.kind === "withdrawal" ? "снятие" : "внесение"}</small>
          </div>
          <strong className="ledger-budget-sum">{amount(row.operation.minor.replace(/^-/u, ""), row.operation.currency)}</strong>
          <div className="ledger-budget-row-actions">
            <Button rank="quiet" onClick={() => act(() => actions.confirmCash({ account: row.operation.account, id: row.operation.id }, row.wallet,
              counted ? true : undefined))}>{counted ? `Это наличные, пересчитать сверку ${formatDay(counted)}` : "Это наличные"}</Button>
            <Button rank="quiet" onClick={() => act(() => actions.dismissCash({ account: row.operation.account, id: row.operation.id }))}>Не наличные</Button>
          </div>
        </li>; })}
      </ul>
      {suggestions.length > shown && <p className="ledger-overview-muted">И ещё {suggestions.length - shown} — перенесите их все за период.</p>}
    </>}
    {open?.kind === "batch" && <BatchDialog region={region} currency={own.currency} today={view.today} actions={actions} onClose={() => setOpen(null)}
      countedOn={own.cash.wallets[0]?.on ?? null} />}
    {open?.kind === "source" && <SourceDialog wallet={open.wallet} categories={view.categories} actions={actions} onClose={() => setOpen(null)} />}
    {open?.kind === "wallet" && <WalletDialog region={region} currency={own.currency} today={view.today} actions={actions} onClose={() => setOpen(null)} />}
  </>;
}

function BatchDialog({ region, currency, today, actions, onClose, countedOn }: {
  region: Region; currency: string; today: string; actions: CashBlockActions; onClose(): void; countedOn: string | null;
}) {
  const [from, setFrom] = useState<string | undefined>();
  const [through, setThrough] = useState<string | undefined>();
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const count = async () => {
    setBusy(true);
    setError("");
    try {
      setPreview(await actions.previewBatch(region, from, through));
    } catch (reason) {
      setError(failure(reason));
    } finally {
      setBusy(false);
    }
  };
  const total = preview ? preview.withdrawals.count + preview.deposits.count : 0;
  const recount = Boolean(preview?.earliest && countedOn && preview.earliest <= countedOn);
  return <ConfirmDialog title={`Перенести наличные · ${currency}`} confirm={preview?.wallet ? "Перенести в кошелёк" : "Завести кошелёк и перенести"}
    busy={busy} canConfirm={Boolean(preview) && total > 0} onCancel={onClose} onConfirm={async () => {
      if (!preview) return;
      setBusy(true);
      setError("");
      try {
        await actions.confirmBatch(region, preview.token, from, through, recount || undefined);
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">Снятия в банкомате станут переводом в кошелёк, внесения — переводом из него. Пустые даты — вся история.</p>
    <FieldGrid>
      <Field label="С даты">{control => <DateField {...control} max={today} onChange={day => { setFrom(day); setPreview(null); }} />}</Field>
      <Field label="По дату">{control => <DateField {...control} max={today} onChange={day => { setThrough(day); setPreview(null); }} />}</Field>
    </FieldGrid>
    {!preview && <div><Button rank="secondary" disabled={busy} onClick={count}>Посчитать</Button></div>}
    {preview && <dl className="ledger-budget-count" aria-label="Перенос наличных">
      <div><dt>Снятия</dt><dd>{preview.withdrawals.count} · {amount(preview.withdrawals.minor, currency)}</dd></div>
      <div><dt>Внесения</dt><dd>{preview.deposits.count} · {amount(preview.deposits.minor, currency)}</dd></div>
    </dl>}
    {preview && preview.months.length > 0 && <dl className="ledger-budget-count" aria-label="Траты переносимых снятий по месяцам: было → станет">
      {preview.months.map(row => <div key={row.month}><dt>{monthTitle(row.month)}</dt>
        <dd>{amount(row.beforeMinor, currency)} → {amount(row.afterMinor, currency)}</dd></div>)}
    </dl>}
    {preview && total === 0 && <Notice tone="info">За этот период переносить нечего.</Notice>}
    {recount && countedOn && <Notice tone="warning">Часть операций — в уже сверенном периоде: сверку {formatDay(countedOn)} нужно будет
      пересчитать.</Notice>}
    {preview && preview.shortMinor !== "0" && <Notice tone="warning">После переноса в кошельке не хватит {amount(preview.shortMinor, currency)}
      {preview.shortSince ? ` с ${formatDay(preview.shortSince)}` : ""}: внесено больше, чем было на руках. Укажите потом источник наличных
      (накопления, обмен валюты, доход) — до этого он не считается доходом.</Notice>}
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}

const sourceLabels: Record<SourceKind, string> = {
  savings: "Накопления наличными (свои деньги)", exchange: "Обмен валюты (свои деньги)", income: "Доход", not_income: "Другое, не доход",
};

function SourceDialog({ wallet, categories, actions, onClose }: {
  wallet: Wallet; categories: BudgetMonthView["categories"]; actions: CashBlockActions; onClose(): void;
}) {
  const [kind, setKind] = useState<SourceKind>("savings");
  const [text, setText] = useState(sumInput(wallet.shortMinor));
  const [on, setOn] = useState<string | undefined>(wallet.shortSince ?? undefined);
  const [category, setCategory] = useState("income-other");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const minor = parseSum(text);
  const incomes = categories.filter(row => row.type === "income" && !row.hidden);
  const ready = Boolean(minor && on) && (kind !== "not_income" || reason.trim().length > 0);
  return <ConfirmDialog title={`Источник наличных · ${wallet.title}`} confirm="Сохранить источник" busy={busy} canConfirm={ready} onCancel={onClose}
    onConfirm={async () => {
      if (!minor || !on) return;
      setBusy(true);
      setError("");
      try {
        await actions.addSource({ wallet: wallet.id, on, minor, kind, ...kind === "income" ? { category } : {},
          ...reason.trim() ? { reason: reason.trim() } : {} });
        onClose();
      } catch (failureReason) {
        setError(failure(failureReason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">Не знаете — закройте окно: нехватка останется, в доход она не пойдёт.</p>
    <FieldGrid>
      <Field label="Откуда наличные">{control => <select {...control} value={kind} onChange={event => setKind(event.currentTarget.value as SourceKind)}>
        {(Object.keys(sourceLabels) as SourceKind[]).map(value => <option key={value} value={value}>{sourceLabels[value]}</option>)}
      </select>}</Field>
      <Field label="Дата">{control => <DateField {...control} defaultValue={wallet.shortSince ?? undefined} onChange={setOn} />}</Field>
      <Field label={`Сумма, ${wallet.currency === "EUR" ? "€" : "₽"}`} error={text.trim() && !minor ? "Сумма больше нуля." : undefined}>
        {control => <input {...control} inputMode="decimal" value={text} onChange={event => setText(event.currentTarget.value)} />}</Field>
      {kind === "income" && <Field label="Категория дохода">{control => <select {...control} value={category}
        onChange={event => setCategory(event.currentTarget.value)}>{incomes.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>}</Field>}
      <Field label={kind === "not_income" ? "Пояснение" : "Пояснение (необязательно)"} hint="Например: возврат долга, подарок.">
        {control => <input {...control} maxLength={200} value={reason} onChange={event => setReason(event.currentTarget.value)} />}</Field>
    </FieldGrid>
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}

function WalletDialog({ region, currency, today, actions, onClose }: {
  region: Region; currency: string; today: string; actions: CashBlockActions; onClose(): void;
}) {
  const [on, setOn] = useState<string | undefined>(today);
  const [text, setText] = useState("");
  const [explanation, setExplanation] = useState("Накопления наличными");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const minor = text.trim() ? parseSum(text, true) : null;
  return <ConfirmDialog title={`Кошелёк ${currency}`} confirm="Завести кошелёк" busy={busy}
    canConfirm={!text.trim() || (minor !== null && Boolean(on))} onCancel={onClose} onConfirm={async () => {
      setBusy(true);
      setError("");
      try {
        await actions.openWallet(region, minor !== null && on ? { on, minor, explanation: explanation.trim() } : null);
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">Стартовый остаток — ваши накопления наличными на дату; это не доход. Можно оставить пустым.</p>
    <FieldGrid>
      <Field label="Дата остатка">{control => <DateField {...control} defaultValue={today} max={today} onChange={setOn} />}</Field>
      <Field label={`Остаток, ${currency === "EUR" ? "€" : "₽"}`} error={text.trim() && minor === null ? "Сумма, например 100 или 100,50." : undefined}>
        {control => <input {...control} inputMode="decimal" value={text} onChange={event => setText(event.currentTarget.value)} />}</Field>
      <Field label="Пояснение">{control => <input {...control} maxLength={200} value={explanation} onChange={event => setExplanation(event.currentTarget.value)} />}</Field>
    </FieldGrid>
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}
