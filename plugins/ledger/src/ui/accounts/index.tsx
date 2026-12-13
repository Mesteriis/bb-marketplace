import { useEffect, useRef, useState } from "react";
import type { CountryBalances } from "../../core/accounts/balances.ts";
import type { StatementFormat } from "../../core/accounts/contract.ts";
import type { AccountView } from "../../core/accounts/model.ts";
import type { TransferSuggestion } from "../../core/accounts/transfers.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { useUndoOffer } from "../kit/undo-bar.tsx";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { Notice } from "../kit/notice.tsx";
import { amount } from "../kit/money.ts";
import { AccountForm, type AccountPayload } from "./account-form.tsx";
import { currentLines, sinceText, type CurrentRow } from "./current-model.ts";
import {
  accountNumber, accountTitle, balanceText, countryName, decisionText, formatLabels, kindLabels, purposeLabels, type BalanceRow,
  type TransferDecision,
} from "./model.ts";
import "./accounts.css";

type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
type Key = { account: string; id: string };
type CountryCurrent = { country: string; accounts: readonly (CountryBalances["accounts"][number] & { current?: readonly CurrentRow[] })[] };
/** A ZenMoney account bound to no Ledger account: shown apart, outside Ledger's totals. */
export type ZenmoneyOnly = { zmAccount: string; title: string; type: string; currency: string | null; minor: string | null };
export type AccountList = { accounts: readonly AccountView[]; balances: readonly CountryCurrent[]; problems: readonly string[];
  zenmoneyOnly?: readonly ZenmoneyOnly[]; fromZenmoney?: readonly { account: string; since: string | null }[] };
export type AccountCard = {
  account: AccountView; balances: readonly BalanceRow[]; current?: readonly CurrentRow[];
  settlements: readonly { clientId: string; contractId: string; contour: "autonomo" | "employment" }[];
  operations: readonly (Key & { date: string; minor: string; currency: string; description: string })[];
  more: boolean; transfers: readonly TransferSuggestion[];
  /** The account's decided transfers: the owner's, or the ZenMoney sync's (`automatic`, small slice 16). */
  decided?: readonly TransferDecision[];
};

export type AccountStatement = { format: StatementFormat; content: string };
export type ImportPreview = { counts: { insert: number; same: number; conflict: number; pending?: number }; conflicts: readonly string[];
  token: string; format: StatementFormat; operations: number; skipped: Readonly<Record<string, number>> };

export interface AccountsScreenProps {
  list: Data<AccountList>;
  /** Credits expected by an exchange deal (small slice 18), by account: shown beside the balance, never added to it. */
  expectedExchange?: readonly { account: string; minor: string; currency: string }[];
  selected?: string;
  select(id: string | undefined): void;
  card?: Data<AccountCard>;
  create(payload: AccountPayload): Promise<string>;
  update(id: string, payload: AccountPayload): Promise<void>;
  close(id: string, closedOn: string): Promise<void>;
  /** Full requisites as lines and as one text for a transfer; only on the owner's action. */
  reveal(id: string, currency?: string): Promise<string>;
  copy(text: string): Promise<void>;
  readStatement(file: File): Promise<AccountStatement>;
  previewImport(id: string, statement: AccountStatement): Promise<ImportPreview>;
  applyImport(id: string, statement: AccountStatement, token: string): Promise<void>;
  decideTransfer(pair: TransferSuggestion, confirm: boolean): Promise<void>;
  /** «Отменить» of a decision just made: the pair is a plain proposal again. */
  takeBackTransfer(pair: TransferSuggestion): Promise<void>;
  /** A confirmed transfer back to the proposals (small slice 16): the sync leaves it there for the owner. */
  returnTransfer(row: TransferDecision): Promise<void>;
  /** Links a debit and a credit by hand, e.g. a currency exchange within the account. */
  linkTransfer(from: Key, to: Key): Promise<void>;
  /** «Привязать в ZenMoney»: the ZenMoney section, where an account is bound. */
  openZenmoney?(): void;
  today: string;
}

const listColumns = [
  { key: "bank", label: "Банк" }, { key: "number", label: "Счёт" }, { key: "purpose", label: "Назначение" },
  { key: "balance", label: "Остаток" }, { key: "state", label: "Статус" }, { key: "action", label: "Действия", align: "end" as const },
];

function State({ account }: { account: Pick<AccountView, "closedOn"> }) {
  return account.closedOn
    ? <span className="ledger-badge" data-tone="neutral">Закрыт {formatDay(account.closedOn)}</span>
    : <span className="ledger-badge" data-tone="success">Открыт</span>;
}

/**
 * The current balance (owner's decision of 11.12.2026): the main figure, the statement and what came after it, the check
 * against ZenMoney; the statement's other products (Revolut's pockets) as before. Without one — the statement's rows.
 */
function Balances({ rows, current, limitMinor, currency }: { rows: readonly BalanceRow[]; current?: readonly CurrentRow[]; limitMinor?: string | null; currency?: string }) {
  if (current?.length) {
    const others = rows.filter(row => row.product && row.product !== "Текущий" && row.product !== "Current");
    return <span className="ledger-account-lines">
      {current.map(row => {
        const lines = currentLines(row, limitMinor ?? null);
        return <span key={row.currency} className="ledger-account-lines">
          <strong>{lines.main}</strong>
          <span className="ledger-account-muted">{lines.detail}</span>
          {lines.doubts && <span className="ledger-account-muted">{lines.doubts}</span>}
          {lines.check && <span className="ledger-badge" data-tone={lines.check.tone}>{lines.check.text}</span>}
        </span>;
      })}
      {others.map(row => <span key={`${row.product}:${row.currency}`} className="ledger-account-muted">{balanceText(row)}</span>)}
    </span>;
  }
  if (!rows.length) {
    return <span className="ledger-account-muted">{limitMinor && currency
      ? `Лимит ${amount(limitMinor, currency)} · нет выписки` : "Нет выписки"}</span>;
  }
  return <span className="ledger-account-lines">{rows.map(row =>
    <span key={`${row.product}:${row.currency}`}>{balanceText(row, limitMinor)}</span>)}</span>;
}

/** «Банковские счета»: the owner's accounts by country, a card with requisites, statements and transfers. */
export function AccountsScreen(props: AccountsScreenProps) {
  const [creating, setCreating] = useState(false);
  const { list } = props;
  if (props.selected) return <AccountCardView {...props} id={props.selected} />;
  return <section className="ledger-bank ledger-accounts" aria-label="Банковские счета">
    <div className="ledger-bank-toolbar">
      <p className="ledger-bank-note">Счета владельца по странам. Остаток — последняя выписка и операции после неё из ZenMoney, без пересчёта валют.</p>
      <div className="ledger-bank-actions">
        <Button rank="primary" aria-expanded={creating} onClick={() => setCreating(value => !value)}>Добавить счёт</Button>
      </div>
    </div>
    {creating && <AccountForm cancel={() => setCreating(false)} save={async payload => {
      const id = await props.create(payload);
      setCreating(false);
      props.select(id);
    }} />}
    {list.status === "loading" && <p role="status">Загрузка счетов…</p>}
    {list.status === "error" && <Notice tone="error">{list.message}</Notice>}
    {list.status === "ready" && <AccountTable {...props} value={list.value} />}
  </section>;
}

/** «ожидается 830,00 € по обмену» beside an account's balance (the balance is the statement's only). */
function ExpectedExchange({ rows, account }: { rows?: AccountsScreenProps["expectedExchange"]; account: string }) {
  const own = (rows ?? []).filter(row => row.account === account);
  return own.length ? <span className="ledger-account-muted">{own.map(row => `ожидается ${amount(row.minor, row.currency)} по обмену`).join(" · ")}</span> : null;
}

function AccountTable({ value, select, expectedExchange, openZenmoney }: AccountsScreenProps & { value: AccountList }) {
  const byId = new Map(value.accounts.map(account => [account.id, account]));
  const made = new Map((value.fromZenmoney ?? []).map(row => [row.account, row.since]));
  const row = (account: AccountView, rows: readonly BalanceRow[], current?: readonly CurrentRow[]): TableRow => ({
    id: account.id, muted: Boolean(account.closedOn),
    cells: {
      bank: <span className="ledger-account-lines"><strong>{account.bank}</strong>
        {account.holder && <span className="ledger-account-muted">{account.holder}</span>}
        {made.has(account.id) && <span className="ledger-badge" data-tone="warning">создан из ZenMoney, проверьте карточку</span>}
        {made.get(account.id) && <span className="ledger-account-muted">{sinceText(made.get(account.id)!)}</span>}</span>,
      number: accountNumber(account),
      purpose: `${purposeLabels[account.purpose]} · ${account.currencies.join(", ")}${account.kind === "credit" ? " · кредитная карта" : ""}`,
      balance: account.archived ? <span className="ledger-account-muted">Только в истории договора</span>
        : <span className="ledger-account-lines"><Balances rows={rows} current={current} limitMinor={account.credit?.limitMinor ?? null} currency={account.currencies[0]} />
          <ExpectedExchange rows={expectedExchange} account={account.id} /></span>,
      state: <State account={account} />,
      action: <Button rank="quiet" className="ledger-account-open" aria-label={`Открыть счёт ${accountTitle(account)}`}
        onClick={() => select(account.id)}>Открыть</Button>,
    },
  });
  const groups = value.balances.map(country => ({
    id: country.country,
    label: countryName(country.country),
    rows: country.accounts.flatMap(({ id, rows, current }) => {
      const account = byId.get(id);
      return account ? [row(account, rows, current)] : [];
    }),
  }));
  // ZenMoney accounts bound nowhere (the owner called them «чужой», or unbound what the sync made): apart, never in totals.
  const only = value.zenmoneyOnly ?? [];
  if (only.length) groups.push({ id: "zenmoney-only", label: "Только в ZenMoney", rows: only.map(item => ({ id: `zm:${item.zmAccount}`, cells: {
    bank: <span className="ledger-account-lines"><strong>{item.title}</strong><span className="ledger-account-muted">Не привязан к счёту Ledger</span></span>,
    number: "—",
    purpose: item.currency ?? "—",
    balance: item.minor !== null && item.currency ? <span className="ledger-account-lines"><strong>{amount(item.minor, item.currency)}</strong>
      <span className="ledger-account-muted">по ZenMoney · не входит в итоги</span></span> : <span className="ledger-account-muted">—</span>,
    state: <span className="ledger-badge" data-tone="neutral">В ZenMoney</span>,
    action: openZenmoney ? <Button rank="quiet" className="ledger-account-open" aria-label={`Привязать в ZenMoney: ${item.title}`}
      onClick={openZenmoney}>Привязать в ZenMoney</Button> : null,
  } })) });
  // Accounts known only from replaced settlements: kept for history, without balances.
  const archived = value.accounts.filter(account => account.archived);
  if (archived.length) groups.push({ id: "archive", label: "Архив", rows: archived.map(account => row(account, [])) });
  return <>
    {value.problems.map(problem => <Notice key={problem} tone="warning">{problem}</Notice>)}
    {groups.length
      ? <DataTable label="Счета владельца" columns={listColumns} groups={groups} />
      : <EmptyState>Счетов пока нет. Добавьте первый счёт.</EmptyState>}
  </>;
}

function AccountCardView(props: AccountsScreenProps & { id: string }) {
  const { card, id } = props;
  return <section className="ledger-bank ledger-accounts" aria-label="Карточка счёта">
    <div className="ledger-bank-toolbar">
      <Button rank="quiet" onClick={() => props.select(undefined)}>← Все счета</Button>
    </div>
    {(!card || card.status === "loading") && <p role="status">Загрузка счёта…</p>}
    {card?.status === "error" && <Notice tone="error">{card.message}</Notice>}
    {card?.status === "ready" && <CardBody key={id} {...props} value={card.value} />}
  </section>;
}

type Panel = "edit" | "close" | "import" | undefined;

function CardBody(props: AccountsScreenProps & { value: AccountCard }) {
  const { value } = props;
  const { account } = value;
  const [panel, setPanel] = useState<Panel>();
  // What «Вернуть в предложенные» said: the row and its block go, the message stays with the proposals (review 2 of small
  // slice 16), and the focus moves there.
  const [transferNote, setTransferNote] = useState<string>();
  const toggle = (next: Panel) => setPanel(current => current === next ? undefined : next);
  const facts: [string, string][] = [
    ["Счёт", accountNumber(account)],
    ["Получатель", account.holder ?? "—"],
    ["Страна", countryName(account.country)],
    ["Назначение", purposeLabels[account.purpose]],
    ["Вид", kindLabels[account.kind]],
    ["Валюты", account.currencies.join(", ")],
    ...(account.openedOn ? [["Открыт", formatDay(account.openedOn)] as [string, string]] : []),
    ...(account.closedOn ? [["Закрыт", formatDay(account.closedOn)] as [string, string]] : []),
    ...(account.credit ? [["Договор", account.credit.contractMask] as [string, string]] : []),
    ...value.settlements.map(row => ["Расчётный счёт договора",
      `${row.contractId} · ${row.contour === "autonomo" ? "autónomo" : "трудовой"}`] as [string, string]),
  ];
  return <>
    <header className="ledger-account-head">
      <h2>{accountTitle(account)}</h2>
      <State account={account} />
    </header>
    <dl className="ledger-account-facts">
      {facts.map(([label, text], index) => <div key={`${label}:${index}`}><dt>{label}</dt><dd>{text}</dd></div>)}
      <div><dt>{account.kind === "credit" ? "Долг" : "Остаток"}</dt>
        <dd><span className="ledger-account-lines"><Balances rows={value.balances} current={value.current} limitMinor={account.credit?.limitMinor ?? null} currency={account.currencies[0]} />
          <ExpectedExchange rows={props.expectedExchange} account={account.id} /></span></dd></div>
    </dl>
    <Requisites {...props} account={account} />
    <div className="ledger-bank-actions">
      {!account.closedOn && <Button rank="primary" aria-expanded={panel === "import"} onClick={() => toggle("import")}>Загрузить выписку</Button>}
      <Button rank="secondary" aria-expanded={panel === "edit"} onClick={() => toggle("edit")}>Изменить</Button>
      {!account.closedOn && <Button rank="quiet" aria-expanded={panel === "close"} onClick={() => toggle("close")}>Закрыть счёт</Button>}
    </div>
    {panel === "edit" && <AccountForm initial={account} cancel={() => setPanel(undefined)} save={async payload => {
      await props.update(account.id, payload);
      setPanel(undefined);
    }} />}
    {panel === "close" && <CloseForm {...props} account={account} done={() => setPanel(undefined)} />}
    {panel === "import" && <StatementImport {...props} account={account} done={() => setPanel(undefined)} />}
    <Transfers {...props} account={account} transfers={value.transfers} note={transferNote} clearNote={() => setTransferNote(undefined)} />
    <DecidedTransfers account={account} list={props.list} decided={value.decided ?? []} returnTransfer={props.returnTransfer} onReturned={setTransferNote} />
    <ManualLink {...props} account={account} operations={value.operations} />
    <h2 className="ledger-account-title">Операции</h2>
    {value.operations.length
      ? <DataTable label="Операции счёта" columns={[
        { key: "date", label: "Дата" }, { key: "description", label: "Описание" }, { key: "amount", label: "Сумма", align: "end" },
      ]} groups={[{ id: "operations", rows: value.operations.map(row => ({ id: row.id, cells: {
        date: formatDay(row.date), description: row.description, amount: amount(row.minor, row.currency),
      } })) }]} />
      : <EmptyState>Операций нет. Загрузите выписку счёта.</EmptyState>}
    {value.more && <p className="ledger-account-muted">Показаны последние 200 операций.</p>}
  </>;
}

function Requisites({ account, reveal, copy }: AccountsScreenProps & { account: AccountView }) {
  const action = useAction();
  const [shown, setShown] = useState<string>();
  const [currency, setCurrency] = useState(account.currencies[0] ?? "");
  if (!account.complete) return <Notice tone="info">Полные реквизиты не заполнены. Их можно добавить через «Изменить».</Notice>;
  const multi = account.scheme === "sepa" && account.currencies.length > 1;
  return <section className="ledger-account-requisites" aria-label="Реквизиты">
    <h2 className="ledger-account-title">Реквизиты{account.kind === "credit" ? " для пополнения" : ""}</h2>
    {shown
      ? <dl className="ledger-account-facts">{shown.split("\n").map(line => {
        const at = line.indexOf(": ");
        return <div key={line}><dt>{line.slice(0, at)}</dt><dd className="ledger-account-secret">{line.slice(at + 2)}</dd></div>;
      })}</dl>
      : <p className="ledger-account-muted">Скрыты: {account.mask}. Полные реквизиты открываются только по действию.</p>}
    <div className="ledger-bank-actions ledger-account-copy">
      {multi && <FieldGrid><Field label="Валюта перевода">{control => <select {...control} value={currency}
        onChange={event => { setCurrency(event.currentTarget.value); setShown(undefined); }}>
        {account.currencies.map(code => <option key={code} value={code}>{code}</option>)}
      </select>}</Field></FieldGrid>}
      <Button rank="secondary" disabled={action.busy} aria-pressed={Boolean(shown)} onClick={() => shown ? setShown(undefined)
        : void action.run(async () => { setShown(await reveal(account.id, multi ? currency : undefined)); })}>
        {shown ? "Скрыть" : "Показать"}</Button>
      {!account.closedOn && <Button rank="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
        await copy(await reveal(account.id, multi ? currency : undefined));
        return "Реквизиты для перевода скопированы.";
      })}>Копировать для перевода</Button>}
    </div>
    {action.feedback}
  </section>;
}

function CloseForm({ account, close, today, done }: AccountsScreenProps & { account: AccountView; done(): void }) {
  const action = useAction();
  return <form className="ledger-bank-import" aria-label="Закрытие счёта" onSubmit={event => {
    event.preventDefault();
    const on = String(new FormData(event.currentTarget).get("closedOn") ?? "");
    void action.run(async () => {
      await close(account.id, on);
      done();
    });
  }}>
    <fieldset disabled={action.busy}>
      <FieldGrid>
        <Field label="Дата закрытия">{control => <DateField {...control} name="closedOn" required defaultValue={today}
          min={account.openedOn} />}</Field>
      </FieldGrid>
      <div className="ledger-bank-actions">
        <Button rank="secondary" type="submit">Закрыть счёт</Button>
        <Button rank="quiet" onClick={done}>Отменить</Button>
      </div>
    </fieldset>
    {action.feedback}
  </form>;
}

function StatementImport({ account, readStatement, previewImport, applyImport, done }: AccountsScreenProps & {
  account: AccountView; done(): void;
}) {
  const action = useAction();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ statement: AccountStatement; result: ImportPreview }>();
  const skipped = preview ? Object.entries(preview.result.skipped) : [];
  return <form className="ledger-bank-import" aria-label="Загрузка выписки" onSubmit={event => {
    event.preventDefault();
    if (!file) return;
    setPreview(undefined);
    void action.run(async () => {
      const statement = await readStatement(file);
      setPreview({ statement, result: await previewImport(account.id, statement) });
    });
  }}>
    <fieldset disabled={action.busy}>
      <FieldGrid>
        <Field label="Выписка: BBVA или Santander XLSX, Revolut CSV, Т-Банк PDF или CSV" wide>{control => <FileField {...control} required
          accept=".xlsx,.csv,.pdf,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={event => { setFile(event.currentTarget.files?.[0]); setPreview(undefined); action.clear(); }} />}</Field>
      </FieldGrid>
      <div className="ledger-bank-actions">
        <Button rank="secondary" type="submit" disabled={!file}>Просмотреть выписку</Button>
        <Button rank="quiet" onClick={done}>Закрыть</Button>
      </div>
    </fieldset>
    {preview && <div className="ledger-bank-preview">
      <p role="status">{formatLabels[preview.result.format]} · Операций: {preview.result.operations} · Новые: {preview.result.counts.insert}
        {" "}· Повторы: {preview.result.counts.same}
        {preview.result.counts.pending ? ` · Ждут решения в «ZenMoney»: ${preview.result.counts.pending}` : ""}</p>
      {skipped.length > 0 && <p className="ledger-account-muted">Пропущены: {skipped.map(([state, count]) => `${state} — ${count}`).join(", ")}</p>}
      {preview.result.counts.conflict > 0 && <Notice tone="error">Конфликт идентификаторов: {preview.result.conflicts.join(", ")}</Notice>}
      <div><Button rank="secondary" disabled={action.busy || preview.result.counts.conflict > 0}
        onClick={() => void action.run(async () => {
          await applyImport(account.id, preview.statement, preview.result.token);
          setPreview(undefined);
          return preview.result.counts.insert ? `Выписка импортирована: новых операций ${preview.result.counts.insert}.` : "Новых операций нет.";
        })}>Импортировать выписку</Button></div>
    </div>}
    {action.busy && <p role="status">Выполняется запрос…</p>}
    {action.feedback}
  </form>;
}

/** The other side of a pair: the owner's account by its title; an account outside the list (an imported id) as it is. */
function nameOf(list: AccountsScreenProps["list"], id: string) {
  const found = list.status === "ready" ? list.value.accounts.find(row => row.id === id) : undefined;
  return found ? accountTitle(found) : id;
}

function Transfers({ account, list, transfers, decideTransfer, takeBackTransfer, note, clearNote }: AccountsScreenProps & { account: AccountView;
  transfers: readonly TransferSuggestion[]; note?: string; clearNote(): void }) {
  const action = useAction();
  const offer = useUndoOffer();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!note) return;
    // The block stays mounted while empty: an earlier decision's message goes with the new one.
    action.clear();
    heading.current?.focus();
  }, [note]);
  if (!transfers.length) return null;
  const side = (key: Key, date: string) => `${key.account === account.id ? "этот счёт" : nameOf(list, key.account)} · ${formatDay(date)}`;
  return <section aria-label="Предложенные переводы" className="ledger-account-requisites">
    <h2 className="ledger-account-title" ref={heading} tabIndex={-1}>Переводы между своими счетами</h2>
    {note && <p className="ledger-feedback" role="status">{note}</p>}
    <p className="ledger-account-muted">Подтверждённый перевод не доход и не расход и не ждёт сверки.</p>
    <DataTable label="Предложенные переводы" columns={[
      { key: "from", label: "Списание" }, { key: "to", label: "Поступление" }, { key: "amount", label: "Сумма", align: "end" },
      { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "transfers", rows: transfers.map(pair => ({ id: `${pair.from.account}/${pair.from.id}`, cells: {
      from: side(pair.from, pair.fromDate), to: side(pair.to, pair.toDate), amount: amount(pair.minor, pair.currency),
      action: <span className="ledger-bank-actions ledger-account-row-actions">
        {pair.held && <span className="ledger-account-muted">{pair.held}</span>}
        <Button rank="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
          clearNote();
          await decideTransfer(pair, true);
          // Done at once, offered back for ten seconds (the bar says it; the block may be gone with the last pair).
          offer({ text: "Перевод подтверждён.", undo: () => takeBackTransfer(pair) });
        })}>Подтвердить</Button>
        <Button rank="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
          clearNote();
          await decideTransfer(pair, false);
          offer({ text: "Пара отклонена: это не перевод.", undo: () => takeBackTransfer(pair) });
        })}>Отклонить</Button>
      </span>,
    } })) }]} />
    {action.feedback}
  </section>;
}

/** The account's decided transfers, folded: who decided and when; a confirmed one goes back to the proposals. */
function DecidedTransfers({ account, list, decided, returnTransfer, onReturned }: { account: AccountView; list: AccountsScreenProps["list"]; decided: readonly TransferDecision[];
  returnTransfer(row: TransferDecision): Promise<void>; onReturned(text: string): void }) {
  const action = useAction();
  if (!decided.length) return null;
  const side = (key: Key) => key.account === account.id ? "этот счёт" : nameOf(list, key.account);
  return <Disclosure label={`Решённые переводы: ${decided.length}`}>
    <DataTable label="Решённые переводы" columns={[
      { key: "from", label: "Списание" }, { key: "to", label: "Поступление" }, { key: "decision", label: "Решение" }, { key: "at", label: "Когда" },
      { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "decided", rows: decided.map(row => ({ id: `${row.from.account}/${row.from.id}/${row.to.account}/${row.to.id}`, cells: {
      from: side(row.from), to: side(row.to), decision: decisionText(row), at: formatDay(row.at.slice(0, 10)),
      action: row.state === "confirmed" ? <Button rank="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
        await returnTransfer(row);
        onReturned("Перевод возвращён в предложенные: синхронизация его не подтвердит, решите сами.");
      })}>Вернуть в предложенные</Button> : null,
    } })) }]} />
    {action.feedback}
  </Disclosure>;
}

/** A currency exchange (or another own transfer the screen did not suggest) linked by hand within this account. */
function ManualLink({ account, operations, linkTransfer }: AccountsScreenProps & { account: AccountView; operations: AccountCard["operations"] }) {
  const action = useAction();
  const debits = operations.filter(row => row.minor.startsWith("-"));
  const credits = operations.filter(row => !row.minor.startsWith("-") && row.minor !== "0");
  const [from, setFrom] = useState(debits[0]?.id ?? "");
  const [to, setTo] = useState(credits[0]?.id ?? "");
  if (!debits.length || !credits.length || account.currencies.length < 2) return null;
  const label = (row: AccountCard["operations"][number]) => `${formatDay(row.date)} · ${amount(row.minor, row.currency)} · ${row.description}`;
  return <Disclosure label="Связать обмен валют вручную">
    <form className="ledger-bank-import" aria-label="Ручная связь обмена" onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        await linkTransfer({ account: account.id, id: from }, { account: account.id, id: to });
        return "Обмен связан: он не доход и не расход.";
      });
    }}>
      <fieldset disabled={action.busy}>
        <FieldGrid>
          <Field label="Списание" wide>{control => <select {...control} value={from} onChange={event => setFrom(event.currentTarget.value)}>
            {debits.map(row => <option key={row.id} value={row.id}>{label(row)}</option>)}
          </select>}</Field>
          <Field label="Поступление" wide>{control => <select {...control} value={to} onChange={event => setTo(event.currentTarget.value)}>
            {credits.map(row => <option key={row.id} value={row.id}>{label(row)}</option>)}
          </select>}</Field>
        </FieldGrid>
        <div className="ledger-bank-actions"><Button rank="secondary" type="submit">Связать</Button></div>
      </fieldset>
      {action.feedback}
    </form>
  </Disclosure>;
}
