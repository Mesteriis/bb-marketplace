// «Периоды» (K3a): the one state of the periods — years, their quarters and months — with what freezes each and what
// changed after it, and the guard of the freezes against each other. Nothing closes or reopens here (K3b).
import type { Change, Freeze, PeriodsCheck, PeriodsView } from "../../core/periods/contract.ts";
import { romanQuarter } from "../../core/spain-tax/text.ts";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Notice } from "../kit/notice.tsx";
import { RowList } from "../kit/row-list.tsx";
import { documentSection, monthName, stateNames } from "./model.ts";
import "./periods.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type PeriodsScreenProps = { view: Data<PeriodsView>; check: Data<PeriodsCheck>; open(section: string): void };

const freezeText = (row: Freeze) => `${row.label}${row.on ? ` · ${formatDay(row.on)}` : ""}`;

function Changes({ label, rows, open }: { label: string; rows: readonly Change[]; open(section: string): void }) {
  if (!rows.length) return null;
  return <RowList label={label} items={rows.map((row, index) => ({ id: `${index}:${row.text}`, title: row.text,
    ...row.document ? { action: { label: "Открыть раздел", accessibleName: `Открыть раздел документа ${row.document}`, onClick: () => open(documentSection(row.document!)) } } : {} }))} />;
}

export function PeriodsScreen({ view, check, open }: PeriodsScreenProps) {
  return <section className="ledger-periods" aria-label="Периоды">
    <p className="ledger-periods-muted">Единое состояние периодов из нынешних заморозок: закрытие расчёта месяца, поданные 130, 303 и 349, архив AEAT,
      закрытый год IRPF. Закрыть или открыть период здесь нельзя.</p>
    {check.status === "error" && <Notice tone="error">{check.message}</Notice>}
    {check.status === "ready" && (check.value.ok
      ? <Notice tone="info" label="Заморозки согласованы">Заморозки согласованы между собой.</Notice>
      : <Notice tone="warning" label="Заморозки расходятся">
        <ul className="ledger-periods-list">{check.value.findings.map(row => <li key={`${row.period}:${row.text}`}><strong>{row.period}.</strong> {row.text}</li>)}</ul>
      </Notice>)}
    {view.status === "loading" && <p role="status">Загрузка периодов…</p>}
    {view.status === "error" && <Notice tone="error">{view.message}</Notice>}
    {view.status === "ready" && (view.value.years.length ? view.value.years.map(year =>
      <section key={year.year} className="ledger-periods-year" aria-label={`${year.year} год`}>
        <h2>{year.year} год <span className="ledger-periods-state" data-state={year.state}>{stateNames[year.state]}</span></h2>
        {year.frozen.length > 0 && <RowList label={`Заморозки ${year.year} года`} items={year.frozen.map((row, index) => ({ id: String(index), title: freezeText(row) }))} />}
        <Changes label={`Изменено после заморозки ${year.year} года`} rows={year.changed} open={open} />
        {year.quarters.map(quarter => {
          const name = `${romanQuarter[quarter.quarter - 1]} квартал ${year.year}`;
          const changed = quarter.changed.length + quarter.months.reduce((sum, month) => sum + month.changed.length, 0);
          return <Disclosure key={quarter.quarter} label={`${name} · ${stateNames[quarter.state]}${changed ? ` · изменено после заморозки: ${changed}` : ""}`}>
            {quarter.frozen.length > 0 && <RowList label={`Заморозки: ${name}`} items={quarter.frozen.map((row, index) => ({ id: String(index), title: freezeText(row),
              ...row.provisional ? { meta: "не подтверждено" } : {} }))} />}
            <Changes label={`Изменено после заморозки: ${name}`} rows={quarter.changed} open={open} />
            <RowList label={`Месяцы: ${name}`} items={quarter.months.map(month => ({ id: month.month, title: monthName(month.month),
              detail: month.frozen.length ? month.frozen.map(freezeText).join("; ") : "Заморозок нет", meta: stateNames[month.state] }))} />
            {quarter.months.map(month => <Changes key={month.month} label={`Изменено после заморозки: ${monthName(month.month)}`} rows={month.changed} open={open} />)}
          </Disclosure>;
        })}
      </section>) : <EmptyState>Периодов нет.</EmptyState>)}
  </section>;
}
