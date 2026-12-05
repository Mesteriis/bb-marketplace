import { Disclosure } from "../kit/disclosure.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { IrpfScreenProps } from "./index.tsx";
import { annualResult, romanQuarter } from "./model.ts";
import { FilingBlock } from "./filing.tsx";

/** «Модель 100»: the Spanish part of the year's return, line by line; Russia only as a reference line. */
export function AnnualBlock(props: IrpfScreenProps) {
  const { annual } = props;
  if (annual.status === "loading") return <p role="status">Загрузка годовой оценки…</p>;
  if (annual.status === "error") return <Notice tone="error">{annual.message}</Notice>;
  const view = annual.value;
  const result = annualResult(view);
  return <div className="ledger-irpf-block">
    <Metrics label={`Модель 100 · ${view.year}`} items={[
      { id: "cuota", label: "Cuota", value: view.cuotaMinor === null ? "не считается" : amount(view.cuotaMinor, "EUR"),
        note: "estatal + Cataluña" },
      { id: "advances", label: "Авансы 130", value: amount(view.advancesMinor, "EUR"), note: "поданные" },
      { id: "result", label: "Итог", value: result.value, note: result.note, tone: result.tone },
    ]} />
    {view.notes.length > 0 && <Notice tone={view.status === "estimated" ? "info" : "warning"} label="Пояснения к годовой оценке">
      <ul className="ledger-irpf-list">{view.notes.map(note => <li key={note}>{note}</li>)}</ul>
    </Notice>}
    {view.status === "estimated" && <FilingBlock view={view} actions={props} />}
    {view.lines.length > 0 && <section className="ledger-irpf-block" aria-label="Расчёт модели 100">
      <h2>Расчёт</h2>
      <dl className="ledger-irpf-lines-list">{view.lines.map(line => <div key={line.key} data-line={line.key}>
        <dt><span>{line.label}</span>{line.note && <span className="ledger-irpf-muted">{line.note}</span>}</dt>
        <dd className="ledger-irpf-amount">{line.minor === null ? "—" : amount(line.minor, "EUR")}</dd>
      </div>)}</dl>
    </section>}
    <RadarDeductions data={props.radarDeductions} />
    <section className="ledger-irpf-block" aria-label="Авансы 130 года">
      <h2>Авансы 130</h2>
      <dl className="ledger-irpf-lines-list">{view.advances.map(row => <div key={row.quarter}>
        <dt><span>{romanQuarter[row.quarter - 1]} квартал</span>{row.note && <span className="ledger-irpf-muted">{row.note}</span>}</dt>
        <dd className="ledger-irpf-amount">{row.filedMinor === null ? "не подан" : amount(row.filedMinor, "EUR")}</dd>
      </div>)}</dl>
    </section>
    <section className="ledger-irpf-block" aria-label="Доход из России">
      <h2>Доход из России</h2>
      <p className="ledger-irpf-muted">Резидентство {view.year}: {view.residence.country === "ES" ? "Испания" : "Россия"} — {view.residence.source}</p>
      {view.foreign.state === "off" && <p className="ledger-irpf-muted">Данных нет: ни расчётных листков, ни сумм года в «Решениях года».</p>}
      {view.foreign.state === "missing" && <Notice tone="warning">Учёт включён, но данных нет: загрузите расчётные листки или укажите доход
        и налог России за год во вкладке «Решения года».</Notice>}
      {view.foreign.state === "counted" && <>
        <p className="ledger-irpf-muted">{view.foreign.included ? "Учитывается в расчётах: основной итог включает Россию." :
          "Справочно, в основной итог не входит."} Включается во вкладке «Россия и резидентство»; зачёт по ст. 80 LIRPF под
          вопросом из-за договора Испания–Россия — ждёт юристов.
          Источник: {view.foreign.source}</p>
        {!view.foreign.complete && <Notice tone="warning">Данные России неполные: итог с учётом России неполный.</Notice>}
        <dl className="ledger-irpf-lines-list">
          {[["Доход из России", view.foreign.incomeMinor], ["Rendimiento del trabajo (−2 000 €)", view.foreign.workNetMinor],
            ["База с ним", view.foreign.baseWithMinor], ["Cuota с ним", view.foreign.cuotaWithMinor],
            ["Зачёт налога России (ст. 80)", view.foreign.creditMinor], ["Добавочный налог Испании", view.foreign.extraMinor],
            ["Итог с Россией, с зачётом по ст. 80", view.foreign.resultWithMinor],
            ["Итог с Россией, без зачёта (договор Испания–Россия)", view.foreign.noCredit.resultMinor]]
            .map(([label, minor]) => <div key={label}><dt><span>{label}</span></dt><dd className="ledger-irpf-amount">{amount(minor, "EUR")}</dd></div>)}
        </dl>
      </>}
    </section>
    <Disclosure label="Допущения">
      <ul className="ledger-irpf-list ledger-irpf-muted">{view.assumptions.map(text => <li key={text}>{text}</li>)}</ul>
    </Disclosure>
  </div>;
}

/** «Радар: возможные вычеты, не учтённые в оценке»: what the radar found, taken in work or waiting; the estimate above
 * does not change. Nothing while the radar has none or does not answer. */
function RadarDeductions({ data }: { data: IrpfScreenProps["radarDeductions"] }) {
  if (data?.status !== "ready" || !data.value.length) return null;
  return <section className="ledger-irpf-block" aria-label="Радар: возможные вычеты, не учтённые в оценке">
    <h2>Радар: возможные вычеты, не учтённые в оценке</h2>
    <p className="ledger-irpf-muted">Найдены «Фискальным радаром» и в расчёт выше не входят: Ledger ничего не применяет автоматически. Учтите их с
      gestoría, если подходят.</p>
    <dl className="ledger-irpf-lines-list">{data.value.map(row => <div key={row.id}>
      <dt><span>{row.title}</span><span className="ledger-irpf-muted">{row.state} · период {row.period}{row.incomplete
        ? " · условия перечислены не полностью" : ""}</span></dt>
      <dd className="ledger-irpf-muted">{row.estimate}</dd>
    </div>)}</dl>
  </section>;
}
