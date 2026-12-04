// One region of «Бюджет»: the month's totals, mandatory payments, categories against limits, outside the plan and cash.
import type { BudgetMonthView, RegionBudgetView } from "../../core/budget/contract.ts";
import { Button } from "../kit/button.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { freeFigure, leftText, mandatoryDetail, paceText, planText, regionTitles, share, statusTone } from "./model.ts";

type Key = { account: string; id: string };

export function RegionBudget({ view, region, notes, onPropose, onLimit, onCount, onCategory, onMandatory, onWallet, onConfirmCash, onDismissCash }: {
  view: BudgetMonthView; region: "ES" | "RU"; notes: readonly string[];
  onPropose(): void; onLimit(category?: string): void; onCount(wallet: string): void; onCategory(category: string | null): void;
  onMandatory(id: string, value: boolean | null): void; onWallet(): void;
  onConfirmCash(operation: Key, wallet: string): void; onDismissCash(operation: Key): void;
}) {
  const own: RegionBudgetView = view[region];
  const { currency } = own;
  const names = new Map(view.categories.map(row => [row.id, row.name]));
  const name = (id: string | null) => id === null ? "Без категории" : names.get(id) ?? id;
  const free = freeFigure(own);
  const title = regionTitles[region];
  const mandatory = own.mandatory;
  return <section className="ledger-budget-region" aria-label={`${title} · ${currency}`}>
    <header className="ledger-budget-head">
      <h2>{title}</h2>
      <span className="ledger-overview-muted">{currency} · без пересчёта</span>
    </header>
    <Metrics label={`Итог месяца · ${title}`} items={[
      { id: "income", label: "Доходы", value: amount(own.income.actualMinor, currency), note: `ожидается ${amount(own.income.expectedMinor, currency)}` },
      { id: "mandatory", label: "Обязательные", value: amount(mandatory.totalMinor, currency),
        note: `осталось ${amount(mandatory.leftMinor, currency)}` },
      { id: "budget", label: "Потрачено", value: amount(own.spentMinor, currency), note: `бюджет ${amount(own.budgetMinor, currency)}` },
      { id: "free", label: free.label, value: free.value, tone: free.tone },
    ]} />
    {notes.map(note => <Notice key={note} tone="warning">{note}</Notice>)}

    <h3 className="ledger-budget-subtitle">Обязательные платежи</h3>
    {mandatory.rows.length ? <ul className="ledger-budget-rows" aria-label={`Обязательные платежи · ${title}`}>
      {mandatory.rows.map(row => <li key={row.key} className="ledger-budget-row" data-status={row.status}>
        <div className="ledger-budget-row-main">
          <span className="ledger-budget-row-title">{row.title}</span>
          <small className="ledger-budget-row-detail" data-tone={statusTone[row.status]}>{mandatoryDetail(row)}</small>
          {row.note && <small className="ledger-budget-row-detail">{row.note}</small>}
        </div>
        <strong className="ledger-budget-sum">{row.minor === null ? "—" : amount(row.minor, row.currency)}</strong>
        <div className="ledger-budget-row-actions">
          {row.subscriptionId && <Button rank="quiet" aria-label={`Не обязательный: ${row.title}`}
            onClick={() => onMandatory(row.subscriptionId!, false)}>Не обязательный</Button>}
        </div>
      </li>)}
    </ul> : <EmptyState>Обязательных платежей в этом месяце нет.</EmptyState>}
    <p className="ledger-overview-muted">Оплачено {amount(mandatory.paidMinor, currency)} · осталось {amount(mandatory.leftMinor, currency)}.
      Обязательные по умолчанию — аренда, жильё, связь, соцстрах и налоги.</p>
    {own.regular.length > 0 && <Disclosure label={`Другие регулярные платежи · ${own.regular.length}`}>
      <ul className="ledger-budget-rows" aria-label={`Другие регулярные платежи · ${title}`}>
        {own.regular.map(row => <li key={row.subscriptionId} className="ledger-budget-row">
          <div className="ledger-budget-row-main"><span className="ledger-budget-row-title">{row.title}</span></div>
          <strong className="ledger-budget-sum">{amount(row.expectedMinor, currency)}</strong>
          <div className="ledger-budget-row-actions">
            <Button rank="quiet" aria-label={`Обязательный: ${row.title}`} onClick={() => onMandatory(row.subscriptionId, true)}>Обязательный</Button>
          </div>
        </li>)}
      </ul>
    </Disclosure>}

    <div className="ledger-budget-section-head">
      <h3 className="ledger-budget-subtitle">Категории</h3>
      <div className="ledger-budget-actions">
        <Button rank="secondary" onClick={onPropose}>Предложить лимиты</Button>
        <Button rank="quiet" onClick={() => onLimit()}>Изменить лимит</Button>
      </div>
    </div>
    {own.categories.length ? <ul className="ledger-budget-rows" aria-label={`Категории с лимитом · ${title}`}>
      {own.categories.map(row => <li key={row.category} className="ledger-budget-row ledger-budget-category" data-over={row.over || undefined}>
        <div className="ledger-budget-row-main">
          <span className="ledger-budget-row-title">{name(row.category)}</span>
          <progress max={100} value={share(row)} aria-label={`${name(row.category)}: ${planText(row, currency)}`} />
          <small className="ledger-budget-row-detail" data-tone={row.paceOverMinor !== "0" ? "warning" : undefined}>
            {paceText(row, currency, own.day, own.days)}</small>
        </div>
        <div className="ledger-budget-sum">
          <strong>{planText(row, currency)}</strong>
          <small data-tone={row.over ? "error" : undefined}>{leftText(row, currency)}</small>
        </div>
        <div className="ledger-budget-row-actions">
          <Button rank="quiet" aria-label={`Изменить лимит: ${name(row.category)}`} onClick={() => onLimit(row.category)}>Лимит</Button>
          <Button rank="quiet" aria-label={`Операции: ${name(row.category)}`} onClick={() => onCategory(row.category)}>Операции</Button>
        </div>
      </li>)}
    </ul> : <EmptyState>Лимитов нет — предложите их по трём прошлым месяцам.</EmptyState>}

    <h3 className="ledger-budget-subtitle">Вне плана · {amount(own.outsidePlan.minor, currency)}</h3>
    {own.outsidePlan.rows.length ? <ul className="ledger-budget-rows" aria-label={`Вне плана · ${title}`}>
      {own.outsidePlan.rows.map(row => <li key={row.category ?? ""} className="ledger-budget-row">
        <div className="ledger-budget-row-main"><span className="ledger-budget-row-title">{name(row.category)}</span></div>
        <strong className="ledger-budget-sum">{amount(row.minor, currency)}</strong>
        <div className="ledger-budget-row-actions">
          <Button rank="quiet" aria-label={`Операции: ${name(row.category)}`} onClick={() => onCategory(row.category)}>Операции</Button>
        </div>
      </li>)}
    </ul> : <EmptyState>Трат вне плана нет.</EmptyState>}
    <p className="ledger-overview-muted">Autónomo — вне бюджета: {amount(own.autonomo.minor, currency)}
      {own.autonomo.count ? ` (${own.autonomo.count} опер.)` : ""}.</p>

    <h3 className="ledger-budget-subtitle">Наличные</h3>
    {own.cash.wallets.length ? <ul className="ledger-budget-rows" aria-label={`Кошельки · ${title}`}>
      {own.cash.wallets.map(wallet => <li key={wallet.id} className="ledger-budget-row">
        <div className="ledger-budget-row-main">
          <span className="ledger-budget-row-title">{wallet.title}</span>
          <small className="ledger-budget-row-detail">{wallet.on ? `остаток на ${formatDay(wallet.on)}` : "остаток не задан"}</small>
        </div>
        <strong className="ledger-budget-sum">{wallet.minor === null ? "—" : amount(wallet.minor, wallet.currency)}</strong>
        <div className="ledger-budget-row-actions">
          <Button rank="quiet" aria-label={`Сверить наличные: ${wallet.title}`} onClick={() => onCount(wallet.id)}>Сверить наличные</Button>
        </div>
      </li>)}
    </ul> : <div className="ledger-budget-empty-action">
      <EmptyState>Кошелька нет: наличные {currency} не учитываются.</EmptyState>
      <Button rank="secondary" onClick={onWallet}>Завести кошелёк {currency}</Button>
    </div>}
    {own.cash.suggestions.length > 0 && <>
      <p className="ledger-overview-muted">Похоже на снятие или внесение наличных — подтвердите, это перевод, а не расход.</p>
      <ul className="ledger-budget-rows" aria-label={`Снятия и внесения · ${title}`}>
        {own.cash.suggestions.map(row => <li key={`${row.operation.account}:${row.operation.id}`} className="ledger-budget-row">
          <div className="ledger-budget-row-main">
            <span className="ledger-budget-row-title">{row.operation.description}</span>
            <small className="ledger-budget-row-detail">{formatDay(row.operation.date)} · {row.operation.accountTitle} · {row.kind === "withdrawal" ? "снятие" : "внесение"}</small>
          </div>
          <strong className="ledger-budget-sum">{amount(row.operation.minor.replace(/^-/u, ""), row.operation.currency)}</strong>
          <div className="ledger-budget-row-actions">
            <Button rank="quiet" onClick={() => onConfirmCash({ account: row.operation.account, id: row.operation.id }, row.wallet)}>Это наличные</Button>
            <Button rank="quiet" onClick={() => onDismissCash({ account: row.operation.account, id: row.operation.id })}>Не наличные</Button>
          </div>
        </li>)}
      </ul>
    </>}
  </section>;
}
