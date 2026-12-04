// «Цели»: savings goals by region — saved of the sum, the monthly contribution, the state; a goal, its archive and the
// allocation of an account shared by several goals. Spain (EUR) and Russia (RUB) apart.
import { useState } from "react";
import type { GoalInput, GoalsListView, GoalViewWire } from "../../core/goals/contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { parseSum, regionTitles, sumInput } from "./model.ts";
import { goalPercent, goalPlanText, goalSavedText, goalStateText, goalStateTone } from "./plan-model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
type Region = "ES" | "RU";
export interface GoalActions {
  saveGoal(input: GoalInput): Promise<void>;
  archiveGoal(id: string, archived: boolean): Promise<void>;
  allocate(account: string, rows: { goal: string; minor: string | null }[]): Promise<void>;
}
type Open = { kind: "edit"; goal: GoalViewWire | null } | { kind: "allocate"; account: string };
const failure = (error: unknown) => error instanceof Error ? error.message : String(error);

export function GoalsPanel({ data, archived, onArchived, actions, act }: {
  data: Resource<GoalsListView>; archived: boolean; onArchived(value: boolean): void; actions: GoalActions; act(run: () => Promise<void>): void;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  if (data.status === "loading") return <p role="status" className="ledger-overview-muted">Загрузка целей…</p>;
  if (data.status === "error") return <Notice tone="error" label="Цели">{data.message}</Notice>;
  const view = data.value;
  return <div className="ledger-budget-plan">
    <div className="ledger-budget-toolbar">
      <Button rank="primary" disabled={!view.accounts.length} onClick={() => setOpen({ kind: "edit", goal: null })}>Новая цель</Button>
      <Button rank="quiet" aria-pressed={archived} onClick={() => onArchived(!archived)}>{archived ? "Скрыть архив" : "Показать архив"}</Button>
      <p className="ledger-overview-muted">Подушка — N месяцев обязательных платежей и бюджета; цель — сумма к сроку.</p>
    </div>
    {!view.accounts.length && <Notice tone="warning">Нет открытых счетов в EUR (Испания) или RUB (Россия): цели копятся на счёте или в кошельке.</Notice>}
    <div className="ledger-budget-regions">{(["ES", "RU"] as const).map(region => {
      const goals = view.goals.filter(row => row.region === region);
      const title = regionTitles[region];
      const shared = [...new Set(goals.filter(row => !row.archived && row.storage.goals > 1).map(row => row.account))];
      return <section key={region} className="ledger-budget-region" aria-label={`Цели · ${title}`}>
        <header className="ledger-budget-head"><h2>{title}</h2><span className="ledger-overview-muted">{region === "ES" ? "EUR" : "RUB"} · без пересчёта</span></header>
        {goals.length ? <ul className="ledger-budget-rows" aria-label={`Цели · ${title}`}>
          {goals.map(goal => <li key={goal.id} className="ledger-budget-row ledger-budget-category" data-archived={goal.archived || undefined}>
            <div className="ledger-budget-row-main">
              <span className="ledger-budget-row-title">{goal.title}{goal.kind === "cushion" ? " · подушка" : ""}{goal.archived ? " · в архиве" : ""}</span>
              <progress max={100} value={goalPercent(goal) ?? 0} aria-label={`${goal.title}: ${goalSavedText(goal)}`} />
              <small className="ledger-budget-row-detail">{goalPlanText(goal)} · {goal.accountTitle}</small>
              {goal.note && <small className="ledger-budget-row-detail" data-tone="warning">{goal.note}</small>}
            </div>
            <div className="ledger-budget-sum">
              <strong>{goal.savedMinor === null ? "нет данных" : amount(goal.savedMinor, goal.currency)}</strong>
              <small>{goal.targetMinor === null ? "сумма не считается" : `из ${amount(goal.targetMinor, goal.currency)}`}</small>
              <small data-tone={goalStateTone[goal.state]}>{goalStateText[goal.state]}</small>
            </div>
            <div className="ledger-budget-row-actions">
              {!goal.archived && <Button rank="quiet" aria-label={`Изменить: ${goal.title}`} onClick={() => setOpen({ kind: "edit", goal })}>Изменить</Button>}
              <Button rank="quiet" aria-label={`${goal.archived ? "Вернуть" : "В архив"}: ${goal.title}`}
                onClick={() => act(() => actions.archiveGoal(goal.id, !goal.archived))}>{goal.archived ? "Вернуть" : "В архив"}</Button>
            </div>
          </li>)}
        </ul> : <EmptyState>Целей нет — заведите подушку или цель накопления.</EmptyState>}
        {shared.map(account => {
          const own = goals.find(row => row.account === account)!;
          return <div key={account} className="ledger-budget-empty-action">
            <p className="ledger-overview-muted">{own.accountTitle}: остаток {own.storage.balanceMinor === null ? "нет данных" : amount(own.storage.balanceMinor, own.currency)},
              {" "}нераспределено {own.storage.unallocatedMinor === null ? "—" : amount(own.storage.unallocatedMinor, own.currency)}{own.storage.over ? " · распределено больше остатка" : ""}.</p>
            <Button rank="secondary" aria-label={`Распределить остаток: ${own.accountTitle}`} onClick={() => setOpen({ kind: "allocate", account })}>Распределить</Button>
          </div>;
        })}
      </section>;
    })}</div>
    {open?.kind === "edit" && <GoalDialog view={view} goal={open.goal} actions={actions} onClose={() => setOpen(null)} />}
    {open?.kind === "allocate" && <AllocateDialog goals={view.goals.filter(row => row.account === open.account && !row.archived)}
      actions={actions} onClose={() => setOpen(null)} />}
  </div>;
}

function GoalDialog({ view, goal, actions, onClose }: { view: GoalsListView; goal: GoalViewWire | null; actions: GoalActions; onClose(): void }) {
  const [id] = useState(() => goal?.id ?? crypto.randomUUID());
  const [title, setTitle] = useState(goal?.title ?? "");
  const [kind, setKind] = useState<"target" | "cushion">(goal?.kind ?? "target");
  const [region, setRegion] = useState<Region>(goal?.region ?? view.accounts[0]?.region ?? "ES");
  const accounts = view.accounts.filter(row => row.region === region);
  const [account, setAccount] = useState(goal?.account ?? accounts[0]?.id ?? "");
  const [sum, setSum] = useState(goal?.kind === "target" && goal.targetMinor ? sumInput(goal.targetMinor) : "");
  const [months, setMonths] = useState(String(goal?.cushionMonths ?? 3));
  const [deadline, setDeadline] = useState<string | undefined>(goal?.deadline ?? undefined);
  const [contribution, setContribution] = useState(goal?.contributionMinor ? sumInput(goal.contributionMinor) : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const target = kind === "target" ? parseSum(sum) : null;
  const count = Number(months);
  const monthsOk = Number.isInteger(count) && count >= 1 && count <= 24;
  const monthly = contribution.trim() ? parseSum(contribution) : null;
  const sign = region === "ES" ? "€" : "₽";
  const valid = title.trim() && account && (kind === "target" ? target !== null : monthsOk) && (!contribution.trim() || monthly !== null);
  return <ConfirmDialog title={goal ? `Цель · ${goal.title}` : "Новая цель"} confirm={goal ? "Сохранить цель" : "Завести цель"} busy={busy}
    canConfirm={Boolean(valid)} onCancel={onClose} onConfirm={async () => {
      setBusy(true);
      setError("");
      try {
        await actions.saveGoal({ id, title: title.trim(), kind, region, account, deadline: deadline ?? null, contributionMinor: monthly,
          targetMinor: kind === "target" ? target : null, cushionMonths: kind === "cushion" ? count : null });
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">Взнос без суммы считается сам: осталось ÷ месяцев до срока, вверх до {region === "ES" ? "10 €" : "1 000 ₽"}.</p>
    <FieldGrid>
      <Field label="Название" wide>{control => <input {...control} maxLength={80} value={title} onChange={event => setTitle(event.currentTarget.value)} />}</Field>
      <Field label="Вид">{control => <select {...control} value={kind} onChange={event => setKind(event.currentTarget.value as "target" | "cushion")}>
        <option value="target">Цель — сумма</option><option value="cushion">Подушка — месяцы расходов</option></select>}</Field>
      <Field label="Регион">{control => <select {...control} value={region} disabled={Boolean(goal)} onChange={event => {
        const next = event.currentTarget.value as Region;
        setRegion(next);
        setAccount(view.accounts.find(row => row.region === next)?.id ?? "");
      }}>{(["ES", "RU"] as const).filter(item => view.accounts.some(row => row.region === item))
          .map(item => <option key={item} value={item}>{regionTitles[item]} · {item === "ES" ? "EUR" : "RUB"}</option>)}</select>}</Field>
      <Field label="Где копится">{control => <select {...control} value={account} onChange={event => setAccount(event.currentTarget.value)}>
        {accounts.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select>}</Field>
      {kind === "target" ? <Field label={`Сумма цели, ${sign}`} error={sum.trim() && target === null ? "Сумма больше нуля, например 6000." : undefined}>
        {control => <input {...control} inputMode="decimal" value={sum} onChange={event => setSum(event.currentTarget.value)} />}</Field>
        : <Field label="Месяцев расходов" hint="Обязательные платежи + бюджет месяца." error={!monthsOk ? "От 1 до 24." : undefined}>
          {control => <input {...control} inputMode="numeric" value={months} onChange={event => setMonths(event.currentTarget.value)} />}</Field>}
      <Field label="Срок" hint="Необязательно.">{control => <DateField {...control} defaultValue={deadline} onChange={setDeadline} />}</Field>
      <Field label={`Взнос в месяц, ${sign}`} hint="Пусто — расчётный по сроку."
        error={contribution.trim() && monthly === null ? "Сумма больше нуля." : undefined}>
        {control => <input {...control} inputMode="decimal" value={contribution} onChange={event => setContribution(event.currentTarget.value)} />}</Field>
    </FieldGrid>
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}

function AllocateDialog({ goals, actions, onClose }: { goals: GoalViewWire[]; actions: GoalActions; onClose(): void }) {
  const first = goals[0];
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(goals.map(row => [row.id, row.allocatedMinor === null ? "" : sumInput(row.allocatedMinor)])));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = goals.map(row => ({ goal: row.id, text: values[row.id]?.trim() ?? "", minor: values[row.id]?.trim() ? parseSum(values[row.id], true) : null }));
  const wrong = parsed.some(row => row.text && row.minor === null);
  const total = parsed.reduce((sum, row) => sum + BigInt(row.minor ?? "0"), 0n);
  const balance = first?.storage.balanceMinor ?? null;
  const over = balance !== null && total > BigInt(balance);
  return <ConfirmDialog title={`Распределить · ${first?.accountTitle ?? ""}`} confirm="Сохранить распределение" busy={busy}
    canConfirm={!wrong && !over && balance !== null} onCancel={onClose} onConfirm={async () => {
      setBusy(true);
      setError("");
      try {
        await actions.allocate(first.account, parsed.map(row => ({ goal: row.goal, minor: row.minor })));
        onClose();
      } catch (reason) {
        setError(failure(reason));
        setBusy(false);
      }
    }}>
    <p className="ledger-overview-muted">Остаток счёта {balance === null ? "нет данных" : amount(balance, first.currency)}; распределено
      {" "}{amount(total.toString(), first.currency)}{balance !== null && !over ? `, нераспределено ${amount((BigInt(balance) - total).toString(), first.currency)}` : ""}.</p>
    {over && <Notice tone="error">Распределено больше остатка счёта.</Notice>}
    <FieldGrid>{goals.map(row => <Field key={row.id} label={row.title} error={values[row.id]?.trim() && parseSum(values[row.id], true) === null ? "Сумма, например 3000." : undefined}>
      {control => <input {...control} inputMode="decimal" value={values[row.id] ?? ""}
        onChange={event => {
          const value = event.currentTarget.value;
          setValues(current => ({ ...current, [row.id]: value }));
        }} />}
    </Field>)}</FieldGrid>
    {error && <Notice tone="error">{error}</Notice>}
  </ConfirmDialog>;
}
