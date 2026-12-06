import type { DeductionRow } from "../../core/irpf/contract.ts";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { basisLabels } from "../spain-tax/model.ts";
import type { IrpfScreenProps } from "./index.tsx";
import { quarterGroups, reasonLabels, rowTreatment } from "./model.ts";

const money = (minor: string | null) => <span className="ledger-irpf-amount">{minor === null ? "—" : amount(minor, "EUR")}</span>;

/** «Вычеты»: the year's IRPF expenses by quarter with what each cost, the IVA left in model 303 and its source. */
export function DeductionsBlock({ deductions }: IrpfScreenProps) {
  if (deductions.status === "loading") return <p role="status">Загрузка вычетов…</p>;
  if (deductions.status === "error") return <Notice tone="error">{deductions.message}</Notice>;
  const view = deductions.value;
  const groups = quarterGroups(view);
  return <div className="ledger-irpf-block">
    <Metrics label={`Вычеты IRPF ${view.year}`} items={[
      { id: "expenses", label: "Расходы", value: amount(view.expensesMinor, "EUR") },
      { id: "depreciation", label: "Амортизация", value: amount(view.depreciationMinor, "EUR") },
      { id: "total", label: "Всего вычетов", value: amount(view.totalMinor, "EUR"),
        note: view.activityFrom ? `с ${formatDay(view.activityFrom)}` : undefined },
    ]} />
    {view.issues.length > 0 && <Notice tone="warning" label="Что проверить">
      <ul className="ledger-irpf-list">{view.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
    </Notice>}
    {view.afterFiling && view.afterFiling.length > 0 && <Notice tone="warning" label={view.afterFiling.every(row => row.unknown) ? "После фиксации 130 при обновлении: сверьте с поданной формой"
      : "После подачи 130: не вошло в декларацию"}>
      <ul className="ledger-irpf-list" aria-label="После подачи 130">
        {view.afterFiling.map(row => <li key={`${row.quarter}:${row.id}`}>{row.quarter} квартал · {formatDay(row.date)} · {row.title}: было
          {" "}{row.filedMinor === null ? "—" : amount(row.filedMinor, "EUR")}, сейчас {row.nowMinor === null ? "—" : amount(row.nowMinor, "EUR")}
          {" "}(разница {amount(row.differenceMinor, "EUR")}){row.unknown ? " — вошло ли в декларацию, неизвестно" : ""}</li>)}
      </ul>
    </Notice>}
    <section className="ledger-irpf-block" aria-label="Вычеты по кварталам">
      <h2>Вычеты по кварталам</h2>
      {groups.length ? <DataTable label="Вычеты по кварталам" columns={[
        { key: "date", label: "Дата" }, { key: "title", label: "Источник" }, { key: "treatment", label: "Режим IVA" },
        { key: "paid", label: "Оплачено", align: "end" }, { key: "vat", label: "IVA в 303", align: "end" },
        { key: "irpf", label: "Расход IRPF", align: "end" },
      ]} groups={groups.map(group => ({ id: String(group.quarter), label: group.label, rows: group.rows.map(row => tableRow(row)) }))} />
        : <EmptyState>За год нет деловых расходов autónomo.</EmptyState>}
      <Disclosure label="Как считается">
        <ul className="ledger-irpf-list ledger-irpf-muted">{view.assumptions.map(text => <li key={text}>{text}</li>)}</ul>
      </Disclosure>
    </section>
  </div>;
}

function tableRow(row: DeductionRow) {
  return {
    id: `${row.account ?? ""}:${row.id}`,
    muted: row.assetId !== null,
    cells: {
      date: formatDay(row.date),
      title: <span className="ledger-irpf-lines"><span>{row.title}</span>
        <span className="ledger-irpf-muted">{[reasonLabels[row.reason], row.reference].filter(Boolean).join(" · ")}</span>
        {row.assetId && <span className="ledger-irpf-check">Основное средство: амортизируется</span>}
        {row.candidate && <span className="ledger-irpf-check">{row.candidate}</span>}</span>,
      treatment: <span className="ledger-irpf-lines"><span>{rowTreatment(row)}</span>
        {row.basis !== "none" && <span className="ledger-irpf-muted">{basisLabels[row.basis]}</span>}
        {row.note && <span className="ledger-irpf-muted">{row.note}</span>}</span>,
      paid: money(row.paidMinor), vat: money(row.vatDeductedMinor),
      irpf: row.assetId ? <span className="ledger-irpf-muted">в амортизации</span> : money(row.irpfMinor),
    },
  };
}
