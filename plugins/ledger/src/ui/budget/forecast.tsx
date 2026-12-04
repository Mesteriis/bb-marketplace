// «Прогноз»: 12 months of one region — start, receipts, mandatory payments, taxes, budget, goal contributions and the
// end — with the balance line, dips marked, every figure opened to its sources and a «что если» beside the base.
import { useState } from "react";
import type { ForecastView, RegionForecastView } from "../../core/forecast/contract.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { regionTitles } from "./model.ts";
import { dipText, emptyScenario, monthShort, scenarioOf, signedAmount, type ScenarioForm } from "./plan-model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
type Region = "ES" | "RU";
type Scenario = NonNullable<ReturnType<typeof scenarioOf>["scenario"]>;
export interface ForecastActions { onScenario(scenario: Scenario | null): void }

const terms = [
  { key: "income", label: "Поступления" }, { key: "mandatory", label: "Обязательные" }, { key: "taxes", label: "Налоги" },
  { key: "budget", label: "Бюджет" }, { key: "goals", label: "Взносы в цели" }, { key: "oneOff", label: "Разовая трата" },
  { key: "exchange", label: "Обмен валюты" },
] as const;

/** The end balances as a line; the table under it carries the same figures for screen readers. */
function BalanceLine({ base, scenario }: { base: RegionForecastView; scenario: RegionForecastView | null }) {
  const values = [...base.rows, ...scenario?.rows ?? []].flatMap(row => row.endMinor === null ? [] : [Number(BigInt(row.endMinor) / 100n)]);
  if (!values.length) return null;
  const top = Math.max(0, ...values);
  const bottom = Math.min(0, ...values);
  const span = top - bottom || 1;
  const width = 600;
  const height = 120;
  const x = (index: number) => 8 + index * (width - 16) / (base.rows.length - 1);
  const y = (value: number) => 8 + (top - value) * (height - 16) / span;
  const path = (forecast: RegionForecastView) => forecast.rows.map((row, index) => row.endMinor === null ? "" :
    `${index ? "L" : "M"}${x(index).toFixed(1)},${y(Number(BigInt(row.endMinor) / 100n)).toFixed(1)}`).join(" ");
  return <svg className="ledger-forecast-line" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
    aria-label={`Остаток на конец месяца · ${regionTitles[base.region]}: ${base.rows.map(row => `${monthShort(row.month)} ${signedAmount(row.endMinor, base.currency)}`).join(", ")}`}>
    {bottom < 0 && <rect className="ledger-forecast-below" x={0} y={y(0)} width={width} height={height - y(0)} />}
    <line className="ledger-forecast-zero" x1={0} x2={width} y1={y(0)} y2={y(0)} />
    <path className="ledger-forecast-base" d={path(base)} />
    {scenario && <path className="ledger-forecast-scenario" d={path(scenario)} />}
  </svg>;
}

function Sources({ row, currency }: { row: RegionForecastView["rows"][number]; currency: string }) {
  return <dl className="ledger-budget-count" aria-label={`Источники · ${monthShort(row.month)}`}>
    {terms.flatMap(term => row.sources[term.key].map((source, index) => <div key={`${term.key}-${index}`}>
      <dt>{term.label}: {source.label}</dt><dd>{amount(source.minor, currency)}</dd></div>))}
    {row.incomeMissing && <div><dt>Поступления</dt><dd>нет данных</dd></div>}
    {row.taxesMissing.map(label => <div key={label}><dt>Налоги: {label}</dt><dd>нет оценки, не учтено</dd></div>)}
  </dl>;
}

export function ForecastPanel({ data, region, onRegion, actions }: {
  data: Resource<ForecastView>; region: Region; onRegion(region: Region): void; actions: ForecastActions;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  const [form, setForm] = useState<ScenarioForm | null>(null);
  if (data.status === "loading") return <p role="status" className="ledger-overview-muted">Считаю прогноз…</p>;
  if (data.status === "error") return <Notice tone="error" label="Прогноз">{data.message}</Notice>;
  const view = data.value;
  const values = form ?? emptyScenario(view.months[0]);
  const { base, scenario } = view[region];
  const { currency } = base;
  const parsed = scenarioOf(region, values);
  const set = (patch: Partial<ScenarioForm>) => setForm({ ...values, ...patch });
  const end = (row: RegionForecastView["rows"][number]) => {
    const marks = [row.negative ? "провал" : "", row.belowCushion ? "ниже подушки" : ""].filter(Boolean).join(", ");
    return <span data-tone={row.negative ? "error" : row.belowCushion ? "warning" : undefined} className="ledger-forecast-end">
      {signedAmount(row.endMinor, currency)}{marks ? ` · ${marks}` : ""}</span>;
  };
  const exchangeShown = [...base.rows, ...scenario?.rows ?? []].some(row => row.exchangeMinor !== null);
  const exchangeCell = (row: RegionForecastView["rows"][number]) => row.exchangeMinor === null ? "—"
    : `${row.exchangeMinor.startsWith("-") ? "" : "+"}${amount(row.exchangeMinor, currency)}${row.exchangeByAverage ? " · по среднему" : ""}`;
  const rows: TableRow[] = base.rows.map((row, index) => ({
    id: row.month,
    cells: {
      month: <Button rank="quiet" aria-expanded={opened === row.month} aria-label={`Источники: ${monthShort(row.month)}`}
        onClick={() => setOpened(opened === row.month ? null : row.month)}>{monthShort(row.month)}</Button>,
      start: signedAmount(row.startMinor, currency),
      income: row.incomeMissing ? "нет данных" : amount(row.incomeMinor!, currency), mandatory: amount(row.mandatoryMinor, currency),
      taxes: `${amount(row.taxesMinor, currency)}${row.taxesMissing.length ? " · не всё учтено" : ""}`,
      ...exchangeShown ? { exchange: exchangeCell(row) } : {}, budget: row.budgetMissing ? "нет данных" : `${amount(row.budgetMinor, currency)}${row.budgetByAverage ? " · по среднему" : ""}`,
      goals: amount(row.goalsMinor, currency), end: end(row),
      ...scenario ? { scenario: end(scenario.rows[index]) } : {},
    },
    detail: opened === row.month ? <>
      {scenario && <p className="ledger-overview-muted">Базовый прогноз</p>}
      <Sources row={row} currency={currency} />
      {scenario && <p className="ledger-overview-muted">Что если</p>}
      {scenario && <Sources row={scenario.rows[index]} currency={currency} />}
    </> : undefined,
  }));
  const goals = view.goals.filter(row => row.region === region);
  return <div className="ledger-budget-plan">
    <div className="ledger-budget-toolbar" role="group" aria-label="Регион прогноза">
      {(["ES", "RU"] as const).map(item => <Button key={item} rank={item === region ? "secondary" : "quiet"} aria-pressed={item === region}
        onClick={() => onRegion(item)}>{regionTitles[item]} · {item === "ES" ? "EUR" : "RUB"}</Button>)}
      <p className="ledger-overview-muted">Испания и Россия отдельно, без пересчёта. Налоги — оценка, ждёт PBA.</p>
    </div>
    {view.notes.filter(note => region === "RU" ? note.startsWith("Россия:") : !note.startsWith("Россия:"))
      .map(note => <Notice key={note} tone="warning">{note}</Notice>)}
    <section className="ledger-budget-region" aria-label={`Прогноз · ${regionTitles[region]}`}>
      <header className="ledger-budget-head">
        <h2>{regionTitles[region]} · 12 месяцев</h2>
        <span className="ledger-overview-muted">Свободно на начало {signedAmount(base.opening.minor, currency)}
          {base.opening.lines.length ? ` = ${base.opening.lines.map(line => `${line.label} ${amount(line.minor, currency)}`).join(" ")}` : ""}</span>
      </header>
      {base.incomeGap && <Notice tone="warning">Нет данных о поступлениях с {monthShort(base.incomeGap)}: остаток не считается, провал не объявляется.
        Загрузите листки или выписки — или задайте доход в «Что если».</Notice>}
      {dipText(base) ? <Notice tone="warning">{dipText(base)}{scenario ? ` · что если: ${dipText(scenario) ?? "провала нет"}` : ""}</Notice>
        : base.incomeGap ? null : <p className="ledger-overview-muted">Провала нет{scenario ? ` · что если: ${dipText(scenario) ?? "провала нет"}` : ""}.</p>}
      {base.opening.minor === null && <EmptyState>Нет данных об остатках: загрузите выписку — без неё остатки месяцев не считаются.</EmptyState>}
      <BalanceLine base={base} scenario={scenario} />
      {scenario && <p className="ledger-overview-muted">Сплошная линия — базовый прогноз, пунктир — «что если».</p>}
      <p className="ledger-overview-muted">Месяц в таблице раскрывает источники каждого числа.</p>
      <div className="ledger-forecast-table"><DataTable label={`Прогноз по месяцам · ${regionTitles[region]}`} columns={[
        { key: "month", label: "Месяц" }, { key: "start", label: "Начало", align: "end" }, { key: "income", label: "Поступления", align: "end" },
        { key: "mandatory", label: "Обязательные", align: "end" }, { key: "taxes", label: "Налоги", align: "end" },
        ...exchangeShown ? [{ key: "exchange", label: "Обмен", align: "end" as const }] : [],
        { key: "budget", label: "Бюджет", align: "end" }, { key: "goals", label: "Взносы", align: "end" }, { key: "end", label: "Конец", align: "end" },
        ...scenario ? [{ key: "scenario", label: "Что если", align: "end" as const }] : [],
      ]} groups={[{ id: "months", rows }]} /></div>
    </section>
    <Disclosure label="Что если" defaultOpen={Boolean(scenario)}>
      <p className="ledger-overview-muted">Сценарий только считается рядом с базовым и не сохраняется.</p>
      <FieldGrid>
        <Field label="Поступления">{control => <select {...control} value={values.incomeMode}
          onChange={event => set({ incomeMode: event.currentTarget.value as ScenarioForm["incomeMode"] })}>
          <option value="none">Без изменений</option><option value="percent">Изменить на %</option><option value="sum">Изменить на сумму в месяц</option>
        </select>}</Field>
        {values.incomeMode !== "none" && <Field label={values.incomeMode === "percent" ? "Процент, ±" : `Сумма в месяц, ± ${currency === "EUR" ? "€" : "₽"}`}>
          {control => <input {...control} inputMode="decimal" value={values.incomeValue} onChange={event => set({ incomeValue: event.currentTarget.value })} />}</Field>}
        {values.incomeMode !== "none" && <Field label="С месяца">{control => <select {...control} value={values.incomeFrom}
          onChange={event => set({ incomeFrom: event.currentTarget.value })}>{view.months.map(month => <option key={month} value={month}>{monthShort(month)}</option>)}</select>}</Field>}
        <Field label={`Разовая трата, ${currency === "EUR" ? "€" : "₽"}`} hint="Пусто — без неё.">{control => <input {...control} inputMode="decimal"
          value={values.oneOffSum} onChange={event => set({ oneOffSum: event.currentTarget.value })} />}</Field>
        <Field label="В месяце">{control => <select {...control} value={values.oneOffMonth} onChange={event => set({ oneOffMonth: event.currentTarget.value })}>
          {view.months.map(month => <option key={month} value={month}>{monthShort(month)}</option>)}</select>}</Field>
        <Field label="Что за трата">{control => <input {...control} maxLength={80} value={values.oneOffLabel} onChange={event => set({ oneOffLabel: event.currentTarget.value })} />}</Field>
        {goals.length > 0 && <Field label="Взнос в цель">{control => <select {...control} value={values.goal} onChange={event => set({ goal: event.currentTarget.value })}>
          <option value="">Без изменений</option>{goals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}</select>}</Field>}
        <Field label="Обмен: ушло ₽ в месяц" hint="Россия; пусто — по среднему.">{control => <input {...control} inputMode="decimal"
          value={values.exchangeRub} onChange={event => set({ exchangeRub: event.currentTarget.value })} />}</Field>
        <Field label="Обмен: пришло € в месяц" hint="Испания; без пересчёта курса.">{control => <input {...control} inputMode="decimal"
          value={values.exchangeEur} onChange={event => set({ exchangeEur: event.currentTarget.value })} />}</Field>
        {values.goal && <Field label={`Новый взнос, ${currency === "EUR" ? "€" : "₽"}`} hint="0 — без взноса.">{control => <input {...control} inputMode="decimal"
          value={values.goalSum} onChange={event => set({ goalSum: event.currentTarget.value })} />}</Field>}
      </FieldGrid>
      {parsed.error && <Notice tone="error">{parsed.error}</Notice>}
      <div className="ledger-budget-actions">
        <Button rank="secondary" disabled={!parsed.scenario} onClick={() => actions.onScenario(parsed.scenario)}>Посчитать</Button>
        <Button rank="quiet" disabled={!scenario && !form} onClick={() => { setForm(null); actions.onScenario(null); }}>Сбросить</Button>
      </div>
    </Disclosure>
  </div>;
}
