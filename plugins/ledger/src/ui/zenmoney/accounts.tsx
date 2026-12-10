import { useState } from "react";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { amount } from "../kit/money.ts";
import { syncSummary, type ZenmoneyTabProps } from "./index.tsx";
import { accountTypes } from "./model.ts";
import { OutsideAnswered } from "./outside.tsx";

/** ZenMoney accounts against the owner's: only a mapped account's operations reach Ledger, the earlier ones too. */
export function AccountsTab(props: ZenmoneyTabProps) {
  const { view, map, previewMove } = props;
  const action = useAction();
  /** A new owner account for a ZenMoney account with operations already taken over: move them too, or only new ones. */
  const [moving, setMoving] = useState<{ zmAccount: string; account: string; movable: number; kept: number; waiting: number; token: string }>();
  if (!view.accounts.length) return <EmptyState>Счета появятся после первой синхронизации.</EmptyState>;
  const titles = new Map(view.ledgerAccounts.map(row => [row.id, row.title]));
  const apply = (id: string, account: string | null, move?: string) => action.run(async () => {
    setMoving(undefined);
    return syncSummary(await map(id, account, move));
  });
  const choose = (row: ZenmoneyTabProps["view"]["accounts"][number], account: string | null) => {
    if (!account || !row.mapped || row.operations === 0) return apply(row.id, account);
    return action.run(async () => {
      const plan = await previewMove(row.id, account);
      setMoving({ zmAccount: row.id, account, ...plan });
    });
  };
  const rows = view.accounts.map(account => {
    // A closed account stays visible only where it is the current mapping (to let it go).
    const choices = view.ledgerAccounts.filter(row => account.currency && row.currencies.includes(account.currency)
      && (!row.closed || row.id === account.mapped));
    const name = `Счёт Ledger для «${account.title}»`;
    return {
      id: account.id, muted: account.archive || account.removed,
      cells: {
        title: <span className="ledger-zenmoney-lines">
          <span className="ledger-zenmoney-strong">{account.title}</span>
          <span className="ledger-zenmoney-muted">{[accountTypes[account.type] ?? account.type,
            account.digits.length ? `•• ${account.digits.join(", ")}` : "", account.removed ? "удалён в ZenMoney" : account.archive ? "архив" : ""]
            .filter(Boolean).join(" · ")}</span>
        </span>,
        balance: account.balanceMinor !== null && account.currency
          ? <span className="ledger-zenmoney-amount">{amount(account.balanceMinor, account.currency)}</span> : account.currency ?? "—",
        ledger: <span className="ledger-zenmoney-lines">
          <select aria-label={name} value={account.mapped ?? ""} disabled={action.busy || account.removed}
            onChange={event => choose(account, event.target.value || null)}>
            <option value="">Не сопоставлен</option>
            {choices.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
          </select>
          {moving?.zmAccount === account.id ? <span className="ledger-zenmoney-move" role="group" aria-label={`Смена счёта для «${account.title}»`}>
            <span className="ledger-zenmoney-muted">Новый счёт: {titles.get(moving.account)}. Перенести уже перенесённые операции:
              {` ${moving.movable}`}{moving.kept ? `; ${moving.kept} связаны со сверкой, переводом или выпиской и останутся` : ""}.
              {moving.waiting ? ` Сначала решите «Требует решения» по ${moving.waiting} из них.` : ""}</span>
            <span className="ledger-zenmoney-actions">
              <Button rank="primary" disabled={action.busy || moving.waiting > 0} onClick={() => apply(account.id, moving.account, moving.token)}>
                Перенести и сопоставить</Button>
              <Button rank="secondary" disabled={action.busy} onClick={() => apply(account.id, moving.account)}>Только новые</Button>
              <Button rank="quiet" disabled={action.busy} onClick={() => setMoving(undefined)}>Отмена</Button>
            </span>
          </span> : account.mapped && account.operations > 0 && <span className="ledger-zenmoney-muted">При смене счёта можно
            перенести и уже перенесённые операции (кроме сверенных и переводов).</span>}
          {!account.mapped && account.suggestion && <span className="ledger-zenmoney-suggestion">
            <span className="ledger-zenmoney-muted">Похоже: {titles.get(account.suggestion)}</span>
            <Button rank="quiet" disabled={action.busy} aria-label={`Сопоставить «${account.title}» с ${titles.get(account.suggestion)}`}
              onClick={() => apply(account.id, account.suggestion)}>Сопоставить</Button>
          </span>}
          {!account.mapped && !account.suggestion && (account.type === "cash" || account.type === "debt")
            && <span className="ledger-zenmoney-muted">Наличные и долги не переносятся, пока вы их не сопоставите.</span>}
          {!account.mapped && account.outside && <OutsideAnswered zmAccount={account.id} title={account.title} answer={account.outside}
            waiting={account.outsideWaiting} action={action} actions={props} />}
        </span>,
        operations: String(account.operations),
      },
    };
  });
  return <div className="ledger-zenmoney-tab">
    {action.feedback}
    <DataTable label="Счета ZenMoney" columns={[
      { key: "title", label: "Счёт ZenMoney" }, { key: "balance", label: "Остаток", align: "end" },
      { key: "ledger", label: "Счёт Ledger" }, { key: "operations", label: "Операций", align: "end" },
    ]} groups={[{ id: "accounts", rows }]} />
  </div>;
}
