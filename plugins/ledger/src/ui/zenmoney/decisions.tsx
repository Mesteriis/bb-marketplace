import type { ZenmoneyView } from "../../core/zenmoney/contract.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { ZenmoneyTabProps } from "./index.tsx";
import { decisionKinds } from "./model.ts";
import { OutsideQuestion } from "./outside.tsx";

type Operation = NonNullable<ZenmoneyView["decisions"][number]["planned"]>;

function Line({ label, operation }: { label: string; operation: Operation }) {
  return <div className="ledger-zenmoney-operation">
    <span className="ledger-zenmoney-muted">{label}</span>
    <span>{formatDay(operation.date)}</span>
    <span className="ledger-zenmoney-amount">{amount(operation.minor, operation.currency)}</span>
    <span className="ledger-zenmoney-description" title={operation.description}>{operation.description}</span>
  </div>;
}

/** Duplicates with statements, changes of linked operations and deletions that Ledger does not settle by itself. */
export function DecisionsTab(props: ZenmoneyTabProps) {
  const { view, resolve } = props;
  const action = useAction();
  if (!view.decisions.length) return <EmptyState>Решать нечего: всё из ZenMoney перенесено без вопросов.</EmptyState>;
  const run = (key: string, kind: "link" | "separate" | "dismiss", candidate?: string) =>
    action.run(async () => { await resolve(key, kind, candidate); });
  return <div className="ledger-zenmoney-tab">
    {action.feedback}
    <ul className="ledger-zenmoney-decisions" aria-label="Требует решения">
      {view.decisions.map(decision => <li key={decision.key} className="ledger-zenmoney-decision">
        <p className="ledger-zenmoney-strong">{[decisionKinds[decision.kind], decision.accountTitle].filter(Boolean).join(" · ")}</p>
        {decision.kind === "duplicate" && <p className="ledger-zenmoney-muted">В выписке есть операции с той же суммой рядом по дате,
          но Ledger не уверен, что это та же операция. Выберите её или оставьте операции отдельно.</p>}
        {decision.kind === "problem" && <p className="ledger-zenmoney-muted">{decision.reason}. Исправьте операцию в ZenMoney или
          сопоставление счёта; «Понятно» скрывает решение, пока операция не изменится.</p>}
        {decision.kind === "missing" && <p className="ledger-zenmoney-muted">Выписка этого счёта уже покрывает день операции, но
          такой операции в ней нет. Создайте её, если она была (наличные, отмена в банке не прошла), или не берите — например,
          если в ZenMoney это дубль. «Не брать» действует, пока операция в ZenMoney не изменится.</p>}
        {decision.kind === "changed" && <p className="ledger-zenmoney-muted">Операция Ledger подтверждена выпиской, сверкой или
          переводом и не меняется сама. Исправьте её при необходимости вручную.</p>}
        {decision.kind === "deleted" && <p className="ledger-zenmoney-muted">На операцию есть ссылки, поэтому она осталась, но не
          входит в личные финансы и итоги.</p>}
        {decision.kind === "outside" && <>
          <p>{decision.reason}</p>
          <OutsideQuestion zmAccount={decision.key.slice("outside:".length)} title={decision.accountTitle ?? ""} action={action} actions={props} />
        </>}
        {decision.planned && <Line label="ZenMoney" operation={decision.planned} />}
        {decision.current && <Line label="Ledger" operation={decision.current} />}
        {decision.candidates.map(candidate => <div key={candidate.id} className="ledger-zenmoney-candidate">
          <Line label={decision.current ? "Выписка, ждёт" : "Выписка"} operation={candidate} />
          <Button rank="secondary" disabled={action.busy} aria-label={`Связать с операцией выписки ${candidate.description}`}
            onClick={() => run(decision.key, "link", candidate.id)}>Это она</Button>
        </div>)}
        {decision.kind !== "outside" && <div className="ledger-zenmoney-actions">
          {decision.kind === "missing" && <>
            <Button rank="secondary" disabled={action.busy} onClick={() => run(decision.key, "separate")}>Создать</Button>
            <Button rank="quiet" disabled={action.busy} onClick={() => run(decision.key, "dismiss")}>Не брать</Button>
          </>}
          {decision.kind === "missing" ? null : decision.kind === "duplicate"
            ? <Button rank="quiet" disabled={action.busy} onClick={() => run(decision.key, "separate")}>
              {decision.current ? "Оставить обе" : "Перенести отдельно"}</Button>
            : <Button rank="quiet" disabled={action.busy} onClick={() => run(decision.key, "dismiss")}>
              {decision.kind === "changed" ? "Оставить как есть" : "Понятно"}</Button>}
        </div>}
      </li>)}
    </ul>
  </div>;
}
