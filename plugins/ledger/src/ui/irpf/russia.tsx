import { useState } from "react";
import type { AnnualView } from "../../core/irpf/contract.ts";
import type { RussiaYearView } from "../../core/russia-tax/contract.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { IrpfScreenProps } from "./index.tsx";
import { annualResult } from "./model.ts";

const stateText = { ok: "по листку", missing: "нет данных", unrecognized: "листок не прочитан" } as const;
const statusText = { resident: "резидент", nonresident: "нерезидент" } as const;
const rub = (minor: string | null) => minor === null ? "—" : amount(minor, "RUB");
const eur = (minor: string | null) => minor === null ? "—" : amount(minor, "EUR");

/** «Россия и резидентство»: statuses by year, НДФЛ by the payslips, ЭКОС for model 100 and the switch «Учитывать в расчётах». */
export function RussiaBlock({ russia, annual, residence, saveResidence }: IrpfScreenProps) {
  if (russia.status === "loading") return <p role="status">Загрузка данных России…</p>;
  if (russia.status === "error") return <Notice tone="error">{russia.message}</Notice>;
  const view = russia.value;
  return <div className="ledger-irpf-block">
    <Notice tone="warning" label="Справочно, ждёт юристов">
      <strong>Справочно, ждёт юристов.</strong> НДФЛ и доход из России посчитаны по расчётным листкам; статус в России и правило
      ставки решают юристы. Цель 130 этот раздел не меняет никогда.
    </Notice>
    <section className="ledger-irpf-block" aria-label="Резидентство по годам">
      <h2>Резидентство</h2>
      {residence.status === "ready" && <ul className="ledger-irpf-list ledger-irpf-muted">
        {residence.value.map(row => <li key={row.year}>{row.year}: Испания — {statusText[row.es.status]}, Россия — {statusText[row.ru.status]}
          {row.ru.daysInRussia === null ? "" : ` (${row.ru.daysInRussia} дн. в России)`}{row.stored ? "" : " — по умолчанию"}</li>)}
      </ul>}
      {view.residence.warning && <Notice tone="warning">{view.residence.warning}</Notice>}
      <p className="ledger-irpf-muted">Изменить статус и число дней — во вкладке «Решения года».</p>
    </section>
    <NdflSection view={view} />
    <SpainSection view={view} annual={annual.status === "ready" ? annual.value : null} save={saveResidence} />
  </div>;
}

function NdflSection({ view }: { view: RussiaYearView }) {
  const { ndfl } = view;
  const difference = ndfl.differenceMinor === null ? "не считается"
    : ndfl.result === "возврат" ? rub(ndfl.differenceMinor.replace("-", "")) : rub(ndfl.differenceMinor);
  if (!ndfl.months.length) return <section className="ledger-irpf-block" aria-label={`НДФЛ ${view.year}`}>
    <h2>НДФЛ {view.year}</h2>
    <EmptyState>За {view.year} год расчётных листков нет: НДФЛ не считается.</EmptyState>
  </section>;
  return <section className="ledger-irpf-block" aria-label={`НДФЛ ${view.year}`}>
    <h2>НДФЛ {view.year}</h2>
    <Metrics label={`НДФЛ ${view.year}`} items={[
      { id: "base", label: "Начислено", value: rub(ndfl.baseMinor), note: "по листкам" },
      { id: "withheld", label: "Удержано", value: rub(ndfl.withheldMinor), note: "НДФЛ в листках" },
      { id: "tax", label: "По правилу", value: ndfl.taxMinor === null ? "не считается" : rub(ndfl.taxMinor), note: statusText[ndfl.status] },
      { id: "difference", label: "Разница", value: difference, note: ndfl.result ?? "нет данных",
        tone: ndfl.result === "доплата" ? "warning" : ndfl.result === "возврат" ? "success" : undefined },
    ]} />
    {ndfl.rule && <p className="ledger-irpf-muted">{ndfl.rule}</p>}
    {ndfl.issues.length > 0 && <Notice tone="warning" label="НДФЛ неполный">
      <ul className="ledger-irpf-list">{ndfl.issues.map(text => <li key={text}>{text}</li>)}</ul>
    </Notice>}
    {ndfl.deductionsAvailable && <p className="ledger-irpf-muted">Резиденту доступны вычеты 3-НДФЛ (ст. 218–221 НК РФ): не считаются, ждёт юристов.</p>}
    <DataTable label="НДФЛ по месяцам" columns={[
      { key: "month", label: "Месяц" }, { key: "accrued", label: "Начислено", align: "end" }, { key: "ndfl", label: "НДФЛ удержан", align: "end" },
      { key: "state", label: "Данные" },
    ]} groups={[{ id: "months", rows: ndfl.months.map(row => ({ id: row.month, muted: row.state !== "ok", cells: {
      month: monthTitle(row.month), accrued: rub(row.accruedMinor), ndfl: rub(row.ndflMinor), state: stateText[row.state],
    } })) }]} />
    <Disclosure label="Источники ставок">
      <ul className="ledger-irpf-list ledger-irpf-muted">{ndfl.sources.map(text => <li key={text}>{text}</li>)}</ul>
    </Disclosure>
  </section>;
}

function SpainSection({ view, annual, save }: { view: RussiaYearView; annual: AnnualView | null; save: IrpfScreenProps["saveResidence"] }) {
  const { spain } = view;
  const foreign = annual?.foreign.state === "counted" ? annual.foreign : null;
  return <section className="ledger-irpf-block" aria-label="Доход из России в модели 100">
    <h2>Доход из России в модели 100</h2>
    {spain.months.length === 0 ? <p className="ledger-irpf-muted">Листков нет: модель 100 берёт доход и налог России за год из вкладки
      «Решения года», если они указаны.</p> : <><Metrics label="Доход из России" items={[
      { id: "rub", label: "Доход, ₽", value: rub(spain.rubMinor), note: "по листкам" },
      { id: "eur", label: "Доход, €", value: eur(spain.eurMinor), note: spain.complete ? "по курсу ЦБ РФ" : "неполно", tone: spain.complete ? undefined : "warning" },
      { id: "tax", label: "НДФЛ, €", value: eur(spain.taxEurMinor), note: rub(spain.ndflRubMinor) },
    ]} />
    <p className="ledger-irpf-muted">{spain.rateNote}</p></>}
    {spain.issues.length > 0 && <Notice tone="warning" label="Пересчёт в евро неполный">
      <ul className="ledger-irpf-list">{spain.issues.map(text => <li key={text}>{text}</li>)}</ul>
    </Notice>}
    {spain.months.length > 0 && <DataTable label="Пересчёт в евро по месяцам" columns={[
      { key: "month", label: "Месяц" }, { key: "rub", label: "Доход, ₽", align: "end" }, { key: "rate", label: "Курс ЦБ РФ" },
      { key: "eur", label: "Доход, €", align: "end" }, { key: "tax", label: "НДФЛ, €", align: "end" },
    ]} groups={[{ id: "months", rows: spain.months.map(row => ({ id: row.month, muted: row.rate === null, cells: {
      month: monthTitle(row.month), rub: rub(row.rubMinor),
      rate: row.rate ? <span>{row.rate.value.replace(".", ",")} ₽ за {row.rate.nominal} € · выплата {formatDay(row.rateDate)}<br />
        <a href={row.rate.source} target="_blank" rel="noreferrer">ЦБ РФ на {row.rate.date}</a></span> : `нет курса на ${formatDay(row.rateDate)}`,
      eur: eur(row.eurMinor), tax: eur(row.ndflEurMinor),
    } })) }]} />}
    {foreign && annual && <dl className="ledger-irpf-lines-list" aria-label="Итоги модели 100">
      {([["Зачёт налога России (ст. 80 LIRPF)", foreign.creditMinor], ["Добавочный налог Испании", foreign.extraMinor]] as const)
        .map(([label, minor]) => <div key={label}><dt><span>{label}</span></dt><dd className="ledger-irpf-amount">{eur(minor)}</dd></div>)}
      <div data-line="result"><dt><span>Итог без России</span>{foreign.included && <span className="ledger-irpf-muted">справочно</span>}</dt>
        <dd className="ledger-irpf-amount">{eur(withoutRussia(annual.resultMinor, foreign))}</dd></div>
      <div data-line="result"><dt><span>Итог с учётом России</span>{!foreign.included && <span className="ledger-irpf-muted">справочно</span>}</dt>
        <dd className="ledger-irpf-amount">{eur(foreign.resultWithMinor)}</dd></div>
    </dl>}
    {annual && <p className="ledger-irpf-muted">Основной итог модели 100 сейчас: {annualResult(annual).value} ({annualResult(annual).note}).</p>}
    <Switch view={view} save={save} />
  </section>;
}

/** The main result without Russia: when Russia is included, the main one minus the extra tax. */
function withoutRussia(main: string | null, foreign: { included: boolean; extraMinor: string }) {
  if (main === null) return null;
  return foreign.included ? (BigInt(main) - BigInt(foreign.extraMinor)).toString() : main;
}

function Switch({ view, save }: { view: RussiaYearView; save: IrpfScreenProps["saveResidence"] }) {
  const action = useAction();
  const [asking, setAsking] = useState(false);
  const on = view.residence.includeForeign;
  const { stored: _stored, warning: _warning, ...residence } = view.residence;
  return <div className="ledger-irpf-block">
    <label className="ledger-irpf-check-row"><input type="checkbox" checked={on} disabled={action.busy} onChange={() => setAsking(true)} />
      Учитывать в расчётах {view.year} года</label>
    <p className="ledger-irpf-muted">{on ? "Основной итог модели 100 включает доход и зачёт России." : "Выключено: основной итог считается без России."}</p>
    {asking && <ConfirmDialog title={on ? "Не учитывать Россию в расчётах?" : "Учитывать Россию в расчётах?"} busy={action.busy}
      confirm={on ? "Выключить" : "Включить"} onCancel={() => setAsking(false)} onConfirm={() => void action.run(async () => {
        await save({ ...residence, includeForeign: !on });
        setAsking(false);
        return on ? "Выключено." : "Включено.";
      })}>
      <p>{on ? "Основной итог модели 100 снова станет итогом без России." : "Основной итог модели 100 станет итогом с учётом России: доход из России и зачёт налога (ст. 80 LIRPF)."}
        {" "}Цель 130, конверты и кешфлоу не меняются. Это решение юристов: справочно, ждёт PBA.</p>
      {action.feedback}
    </ConfirmDialog>}
    {!asking && action.feedback}
    <Disclosure label="Журнал выключателя">
      {view.switchLog.length ? <ul className="ledger-irpf-list ledger-irpf-muted">{[...view.switchLog].reverse().map(row =>
        <li key={row.at}>{formatDay(row.at)} {row.at.slice(11, 16)} UTC — {row.includeForeign ? "включено" : "выключено"}</li>)}</ul>
        : <p className="ledger-irpf-muted">Выключатель не трогали.</p>}
    </Disclosure>
  </div>;
}
