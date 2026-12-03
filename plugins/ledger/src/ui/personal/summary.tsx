import type { Category } from "../../core/personal/categories.ts";
import type { MonthSummary } from "../../core/personal/summary.ts";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { monthTitle } from "../kit/dates.ts";
import { Notice } from "../kit/notice.tsx";
import { amount } from "../kit/money.ts";
import type { PersonalScreenProps } from "./index.tsx";
import { categoryName, change, regionLabels, sphereLabels } from "./model.ts";

type Currency = MonthSummary["regions"][number]["currencies"][number];
const percent = (value: number) => `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} %`;

export function SummaryTab({ month, summary, categories }: PersonalScreenProps) {
  const list = categories.status === "ready" ? categories.value : [];
  return <div className="ledger-personal-tab">
    <p className="ledger-personal-note">Итоги за {monthTitle(month).toLocaleLowerCase("ru")}: месяц выбирается в строке над разделом.
      Сравнение — с прошлым месяцем и средним трёх предыдущих.</p>
    {summary.status === "loading" && <p role="status">Загрузка итогов…</p>}
    {summary.status === "error" && <Notice tone="error">{summary.message}</Notice>}
    {summary.status === "ready" && <div className="ledger-personal-regions">
      {summary.value.regions.map(region => <section key={region.region} className="ledger-personal-region"
        aria-label={`Итоги: ${regionLabels[region.region]}`}>
        <h2>{regionLabels[region.region]}</h2>
        {region.currencies.length
          ? region.currencies.map(row => <CurrencyBlock key={row.currency} row={row} categories={list} />)
          : <EmptyState>Операций за месяц нет.</EmptyState>}
      </section>)}
    </div>}
  </div>;
}

function CurrencyBlock({ row, categories }: { row: Currency; categories: readonly Category[] }) {
  const money = (minor: string) => amount(minor, row.currency);
  // «прошлый 30,00 € (+12 %) · среднее 25,00 €»: the previous month and the mean of the three before this one.
  const compared = (now: string, previous: string, average: string) => {
    const delta = change(now, previous);
    return `прошлый ${money(previous)}${delta ? ` (${delta})` : ""} · среднее ${money(average)}`;
  };
  const lines = (items: Currency["expenses"], side: string) => items.map(item => ({
    id: `${side}:${item.category ?? ""}`,
    cells: { category: categoryName(categories, item.category), sum: money(item.minor), share: percent(item.sharePercent) },
  }));
  return <section className="ledger-personal-currency" aria-label={`${row.currency}`}>
    <Metrics label={`Итоги в ${row.currency}`} items={[
      { id: "income", label: "Доходы", value: money(row.incomeMinor), note: compared(row.incomeMinor, row.previous.incomeMinor, row.average.incomeMinor) },
      { id: "expenses", label: "Расходы", value: money(row.expensesMinor),
        note: compared(row.expensesMinor, row.previous.expensesMinor, row.average.expensesMinor) },
      { id: "net", label: "Разница", value: money(row.netMinor), tone: row.netMinor.startsWith("-") ? "warning" : "success" },
    ]} />
    {(row.expenses.length > 0 || row.income.length > 0) && <DataTable label={`Категории · ${row.currency}`} columns={[
      { key: "category", label: "Категория" }, { key: "sum", label: "Сумма", align: "end" }, { key: "share", label: "Доля", align: "end" },
    ]} groups={[
      ...(row.expenses.length ? [{ id: "expenses", label: "Расходы", rows: lines(row.expenses, "expense") }] : []),
      ...(row.income.length ? [{ id: "income", label: "Доходы", rows: lines(row.income, "income") }] : []),
    ]} />}
    {row.spheres.length > 0 && <DataTable label={`Сферы · ${row.currency}`} columns={[
      { key: "sphere", label: "Сфера" }, { key: "income", label: "Доходы", align: "end" },
      { key: "expenses", label: "Расходы", align: "end" }, { key: "net", label: "Разница", align: "end" },
    ]} groups={[{ id: "spheres", rows: row.spheres.map(item => ({ id: item.sphere, cells: {
      sphere: sphereLabels[item.sphere], income: money(item.incomeMinor), expenses: money(item.expensesMinor), net: money(item.netMinor),
    } })) }]} />}
  </section>;
}
