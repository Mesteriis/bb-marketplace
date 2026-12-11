// «Прогноз» (the area «Cash Flow»): 12 months of one region — the opening, the end of the chosen period and a scenario's
// effect as three figures, the balance line with «что если» beside it, and the plan by month with every figure opened to
// its sources. The layout is the prototype's `02-cash-flow.png`; the figures and the notices are the forecast's own.
import { useState, type ReactNode } from "react";
import type { ForecastView, RegionForecastView } from "../../core/forecast/contract.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { LineChart } from "../kit/line-chart.ts";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { Segmented } from "../kit/segmented.ts";
import { forecastPlan, type Horizon } from "../overview/forecast-model.ts";
import { regionTitles } from "./model.ts";
import { dipText, emptyScenario, monthShort, scenarioOf, signedAmount, type ScenarioForm } from "./plan-model.ts";
import "./forecast.css";
import "../shell/near.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
type Region = "ES" | "RU";
type Scenario = NonNullable<ReturnType<typeof scenarioOf>["scenario"]>;
export interface ForecastActions { onScenario(scenario: Scenario | null): void }

const terms = [
  { key: "income", label: "Поступления" }, { key: "mandatory", label: "Обязательные" }, { key: "taxes", label: "Налоги" },
  { key: "budget", label: "Бюджет" }, { key: "goals", label: "Взносы в цели" }, { key: "oneOff", label: "Разовая трата" },
  { key: "exchange", label: "Обмен валюты" },
] as const;

const regionOptions = [{ id: "ES", label: "Испания" }, { id: "RU", label: "Россия" }];
const horizonOptions = [{ id: "1", label: "Месяц" }, { id: "3", label: "Квартал" }, { id: "12", label: "Год" }];

function Sources({ row, currency, label = "Источники" }: { row: RegionForecastView["rows"][number]; currency: string; label?: string }) {
  return <dl className="ledger-budget-count" aria-label={`${label} · ${monthShort(row.month)}`}>
    {terms.flatMap(term => row.sources[term.key].map((source, index) => <div key={`${term.key}-${index}`}>
      <dt>{term.label}: {source.label}</dt><dd>{amount(source.minor, currency)}</dd></div>))}
    {row.incomeMissing && <div><dt>Поступления</dt><dd>нет данных</dd></div>}
    {row.taxesMissing.map(label => <div key={label}><dt>Налоги: {label}</dt><dd>нет оценки, не учтено</dd></div>)}
  </dl>;
}

export function ForecastPanel({ data, region, onRegion, actions, near }: {
  data: Resource<ForecastView>; region: Region; onRegion(region: Region): void; actions: ForecastActions;
  /** The wide dashboard: the neighbouring sub-pages of «Cash Flow» in a short form, for the right column. */
  near?: ReactNode;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  const [form, setForm] = useState<ScenarioForm | null>(null);
  const [horizon, setHorizon] = useState<Horizon>(3);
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
  // The plan shows the months of the chosen period, so the figures above and the table say one thing.
  const rows: TableRow[] = base.rows.slice(0, horizon).map((row, index) => ({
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
  // The wide dashboard: from 1500 px the opened month stands in the right column and the table does not unfold.
  const chosen = base.rows.slice(0, horizon).findIndex(row => row.month === opened);
  const plan = forecastPlan(base, scenario, horizon);
  const shown = scenario ? forecastPlan(scenario, null, horizon).figures[1] : plan.figures[1];
  const sign = currency === "EUR" ? "€" : "₽";
  return <div className="ledger-plan">
    <div className="ledger-plan-bar">
      <Segmented label="Регион прогноза" options={regionOptions} value={region} onChange={id => onRegion(id as Region)} />
      <p className="ledger-overview-muted">Испания и Россия отдельно, без пересчёта. Налоги — оценка, ждёт бухгалтера.</p>
    </div>
    {view.notes.filter(note => region === "RU" ? note.startsWith("Россия:") : !note.startsWith("Россия:"))
      .map(note => <Notice key={note} tone="warning">{note}</Notice>)}
    <section className="ledger-plan-region" aria-label={`Прогноз · ${regionTitles[region]}`}>
     <div className="ledger-plan-centre">
      <div className="ledger-plan-figures">
        {plan.figures.map(figure => <article key={figure.id} className="ledger-plan-figure" data-figure={figure.id} data-tone={figure.tone} aria-label={figure.label}>
          <p className="ledger-plan-label">{figure.label}</p>
          <strong className="ledger-plan-value">{figure.value}</strong>
          <p className="ledger-plan-note">{figure.note}</p>
        </article>)}
      </div>
      {base.incomeGap && <Notice tone="warning">Нет данных о поступлениях с {monthShort(base.incomeGap)}: остаток не считается, провал не объявляется.
        Загрузите листки или выписки — или задайте доход в «Что если».</Notice>}
      {dipText(base) ? <Notice tone="warning">{dipText(base)}{scenario ? ` · что если: ${dipText(scenario) ?? "провала нет"}` : ""}</Notice>
        : base.incomeGap ? null : <p className="ledger-overview-muted">Провала нет{scenario ? ` · что если: ${dipText(scenario) ?? "провала нет"}` : ""}.</p>}
      {base.opening.minor === null && <EmptyState>Нет данных об остатках: загрузите выписку — без неё остатки месяцев не считаются.</EmptyState>}
      <div className="ledger-plan-grid">
        <section className="ledger-plan-card" aria-label="Прогноз остатка">
          <header className="ledger-plan-head">
            <div><h2>Прогноз остатка</h2><p className="ledger-plan-note">Остаток по месяцам: поступления минус платежи, налоги и цели</p></div>
            <Segmented label="Горизонт прогноза" options={horizonOptions} value={String(horizon)} onChange={id => setHorizon(Number(id) as Horizon)} />
          </header>
          <p className="ledger-plan-result">
            <strong className="ledger-plan-result-value">{shown.value}</strong>
            <span className="ledger-badge" data-tone={scenario ? undefined : "success"}>{scenario ? "Сценарий" : "Прогноз"}</span>
          </p>
          <p className="ledger-plan-note">{shown.note}</p>
          <LineChart label={`Остаток на конец месяца · ${regionTitles[region]}`} series={plan.series} legend="Базовый прогноз"
            compare={plan.compare ? { label: "Что если", points: plan.compare } : undefined}
            empty="Прогнозу не от чего считать: нет остатка на счетах." format={minor => amount(minor, currency)} />
        </section>
        <section className="ledger-plan-card" aria-label="Что если">
          <header className="ledger-plan-head">
            <div><h2>Что если</h2><p className="ledger-plan-note">Сценарий только считается рядом с базовым и не сохраняется: уход с экрана его сбрасывает.</p></div>
            {scenario && <span className="ledger-badge">Активен</span>}
          </header>
          <FieldGrid>
            <Field label="Поступления">{control => <select {...control} value={values.incomeMode}
              onChange={event => set({ incomeMode: event.currentTarget.value as ScenarioForm["incomeMode"] })}>
              <option value="none">Без изменений</option><option value="percent">Изменить на %</option><option value="sum">Изменить на сумму в месяц</option>
            </select>}</Field>
            {values.incomeMode !== "none" && <Field label={values.incomeMode === "percent" ? "Процент, ±" : `Сумма в месяц, ± ${sign}`}>
              {control => <input {...control} inputMode="decimal" value={values.incomeValue} onChange={event => set({ incomeValue: event.currentTarget.value })} />}</Field>}
            {values.incomeMode !== "none" && <Field label="С месяца">{control => <select {...control} value={values.incomeFrom}
              onChange={event => set({ incomeFrom: event.currentTarget.value })}>{view.months.map(month => <option key={month} value={month}>{monthShort(month)}</option>)}</select>}</Field>}
            <Field label={`Разовая трата, ${sign}`} hint="Пусто — без неё.">{control => <input {...control} inputMode="decimal"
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
            {values.goal && <Field label={`Новый взнос, ${sign}`} hint="0 — без взноса.">{control => <input {...control} inputMode="decimal"
              value={values.goalSum} onChange={event => set({ goalSum: event.currentTarget.value })} />}</Field>}
          </FieldGrid>
          {parsed.error && <Notice tone="error">{parsed.error}</Notice>}
          <div className="ledger-budget-actions">
            <Button rank="quiet" disabled={!scenario && !form} onClick={() => { setForm(null); actions.onScenario(null); }}>Сбросить</Button>
            <Button rank="secondary" disabled={!parsed.scenario} onClick={() => actions.onScenario(parsed.scenario)}>Посчитать</Button>
          </div>
          {scenario && <div className="ledger-plan-scenario" data-tone={plan.figures[2].tone} role="status">
            <p className="ledger-plan-note">Прогноз по сценарию</p>
            <strong className="ledger-plan-result-value">{shown.value}</strong>
            <p className="ledger-plan-note">{plan.figures[2].value} относительно базового</p>
          </div>}
        </section>
      </div>
      <section className="ledger-plan-card" aria-label="План движения денег">
        <header className="ledger-plan-head">
          <div><h2>План движения денег</h2><p className="ledger-plan-note">Месяцы выбранного периода. Месяц в таблице раскрывает источники каждого числа.</p></div>
        </header>
        <div className="ledger-forecast-table"><DataTable label={`Прогноз по месяцам · ${regionTitles[region]}`} columns={[
          { key: "month", label: "Месяц" }, { key: "start", label: "Начало", align: "end" }, { key: "income", label: "Поступления", align: "end" },
          { key: "mandatory", label: "Обязательные", align: "end" }, { key: "taxes", label: "Налоги", align: "end" },
          ...exchangeShown ? [{ key: "exchange", label: "Обмен", align: "end" as const }] : [],
          { key: "budget", label: "Бюджет", align: "end" }, { key: "goals", label: "Взносы", align: "end" }, { key: "end", label: "Конец", align: "end" },
          ...scenario ? [{ key: "scenario", label: "Что если", align: "end" as const }] : [],
        ]} groups={[{ id: "months", rows }]} /></div>
      </section>
     </div>
     <aside className="ledger-plan-context" aria-label="Выбранный месяц и соседние разделы">
      <section className="ledger-plan-card ledger-plan-inspector" aria-label="Выбранный месяц">
        {chosen < 0 ? <>
          <header className="ledger-plan-head"><div><h2>Месяц плана</h2>
            <p className="ledger-plan-note">Выберите месяц в плане: здесь встанут источники каждого его числа.</p></div></header>
        </> : <>
          {/* Opening a month changes this card, not the place of the focus: which month it is, is said aloud — the head
              only, not every number of the card. */}
          <header className="ledger-plan-head" aria-live="polite">
            <div><h2>{monthTitle(base.rows[chosen].month)}</h2><p className="ledger-plan-note">Источники чисел месяца</p></div>
            <Button rank="quiet" onClick={() => setOpened(null)}>Закрыть</Button>
          </header>
          <dl className="ledger-plan-pair">
            <div><dt>Конец месяца</dt><dd>{end(base.rows[chosen])}</dd></div>
            {scenario && <div><dt>Что если</dt><dd>{end(scenario.rows[chosen])}</dd></div>}
          </dl>
          {scenario && <p className="ledger-overview-muted">Базовый прогноз</p>}
          <Sources row={base.rows[chosen]} currency={currency} label="Выбранный месяц" />
          {scenario && <p className="ledger-overview-muted">Что если</p>}
          {scenario && <Sources row={scenario.rows[chosen]} currency={currency} label="Выбранный месяц, что если" />}
        </>}
      </section>
      {near}
     </aside>
    </section>
  </div>;
}
