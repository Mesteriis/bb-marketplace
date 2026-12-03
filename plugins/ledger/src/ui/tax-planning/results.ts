import { createElement as h } from "react";
import type { SavedForecast } from "../../core/tax-planning/model.ts";
import type { CalendarEntry, Comparison, Forecast } from "./contracts.ts";
import { BarChart } from "../kit/bar-chart.tsx";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { comparableVersions, taxAmounts } from "./amounts.ts";
import { money, profileLabel } from "./controls.ts";

const issues: Record<string, string> = {
  "unconfirmed-basis": "Режим для расчёта не подтверждён.",
  "profile-does-not-cover-period": "Подтверждённый профиль действует только в части выбранного периода.",
  "incomplete-financial-data": "В исходном реестре есть пробелы.",
  "territory": "Налоговая территория не указана.",
  "unsupported-territory": "Для этой территории расчёт не поддерживается.",
  "unsupported-year": "Для этого года в ядре нет проверенных правил.",
  "annual-vat-starts-2027": "Годовой режим IVA ещё не действует в этом периоде.",
  "annual-vat-turnover-limit": "Превышен лимит оборота для годового IVA.",
  "annual-vat-advance-month": "В выбранном месяце аванс по годовому IVA не предусмотрен.",
  "aeat-irpf-starts-2027": "Этот порядок расчёта IRPF ещё не действует в выбранном периоде.",
  "irpf-advance-exemption": "Применяется освобождение от авансового платежа IRPF.",
  "unsupported-vat-group-calculation": "Для группы IVA расчёт суммы не поддерживается.",
  "unsupported-irpf-activity": "Ядро не рассчитывает IRPF для этого вида деятельности.",
  "module-assessment-required": "Нужен отдельный расчёт по модулям.",
  "aeat-irpf-assessment-required": "Нужен расчёт AEAT по этому режиму IRPF.",
  "annual-irpf-assessment-required": "Нужен отдельный годовой расчёт IRPF.",
  entries: "Не переданы данные об операциях IVA.",
  reference: "Не указано основание расчёта аванса IVA.",
  "reference.balanceMinor": "Нет суммы из предыдущих деклараций IVA.",
  previousTurnoverMinor: "Не указан оборот предыдущего года.",
  advancesMinor: "Не указана сумма авансов IVA.",
  netBeforeAllowanceMinor: "Не хватает сведений о доходах или допустимых расходах.",
  withholdingYtdMinor: "Не указаны удержания с начала года.",
  withholdingShareBps: "Не указана доля доходов с удержаниями.",
  priorAdvanceBeforeReductionMinor: "Не указана сумма предыдущих авансов IRPF до уменьшения.",
  previousNetIncomeMinor: "Не указан чистый доход предыдущего года.",
  unusedSmallIncomeReductionMinor: "Не указан остаток уменьшения для малых доходов.",
  excludeSimplifiedAllowance: "Не указано, применяется ли вычет в упрощённой прямой оценке.",
  comparison: "Нет данных для сравнения с предыдущим годом.",
  "comparison.annualizedTurnoverMinor": "Не указан приведённый к году оборот для сравнения.",
  "comparison.differentialMinor": "Не указана разница к уплате за год сравнения.",
  "comparison.advancesMinor": "Не указаны авансы за год сравнения.",
};

function explain(issue: string) {
  if (Object.hasOwn(issues, issue)) return issues[issue];
  const field = issue.replace(/^invalid-/, "");
  if (Object.hasOwn(issues, field)) return `Проверьте исходные данные. ${issues[field]} (${issue})`;
  if (field.startsWith("entries[")) return `Проверьте соответствующую операцию или оплату IVA (${issue}).`;
  return `Ядро сообщило о недостающих или некорректных данных (${issue}).`;
}


function DateValue({ value }: { value: string }) {
  return h("time", { dateTime: value }, value);
}

function Deadline({ deadline }: { deadline: CalendarEntry["deadline"] }) {
  return h("div", { className: "ledger-tax-deadline" },
    h("span", { className: "ledger-tax-tag", "data-certainty": deadline.status },
      deadline.status === "published" ? "Опубликовано AEAT" : "Нормативный срок"),
    h("dl", null,
      deadline.opensOn && h("div", null, h("dt", null, "Открытие подачи"), h("dd", null, h(DateValue, { value: deadline.opensOn }))),
      h("div", null, h("dt", null, deadline.event === "automatic-charge" ? "Автоматическое списание" : "Крайний срок подачи"),
        h("dd", null, h(DateValue, { value: deadline.dueOn }))),
      deadline.debitBy && h("div", null, h("dt", null, "Поручение на списание до"), h("dd", null, h(DateValue, { value: deadline.debitBy }))),
    ),
  );
}

function Sources({ sources }: { sources: CalendarEntry["sources"] }) {
  if (!sources.length) return null;
  return h("ul", null, ...sources.map(source => h("li", { key: source.id },
    source.url.startsWith("https://")
      ? h("a", { href: source.url, target: "_blank", rel: "noreferrer" }, source.provision)
      : source.provision)));
}

export function versionLabel(version: SavedForecast) {
  const { period } = version.result;
  return [period?.through ?? version.selection.on, version.scenario?.reason ?? "Базовый прогноз", version.recordedAt].join(" · ");
}

const day = (value: string) => value.split("-").reverse().join(".");

/** The coming payment deadlines as a table with their state; the sources fold below. */
export function Calendar({ entries, open, busy }: {
  entries: readonly CalendarEntry[];
  open: (id: string) => void;
  busy: boolean;
}) {
  return h("section", { className: "ledger-tax-card", "aria-label": "Сроки платежей" },
    h("h2", null, "Сроки платежей"),
    entries.length ? h(DataTable, {
      label: "Сроки платежей",
      columns: [
        { key: "period", label: "Период" }, { key: "forms", label: "Модели" }, { key: "due", label: "Срок" },
        { key: "state", label: "Состояние" }, { key: "action", label: "Действия", align: "end" },
      ],
      groups: [{ id: "deadlines", rows: entries.map(entry => ({ id: entry.forecastId, cells: {
        period: `${day(entry.period.from)} — ${day(entry.period.through)}`,
        forms: entry.forms.length ? entry.forms.join(", ") : "—",
        due: day(entry.deadline.dueOn) + (entry.deadline.event === "automatic-charge" ? " · списание" : " · подача"),
        state: h("span", { className: "ledger-badge", "data-tone": entry.deadline.status === "published" ? "success" : undefined },
          entry.deadline.status === "published" ? "Опубликовано AEAT" : "Нормативный срок"),
        action: h(Button, { rank: "quiet", disabled: busy, "aria-label": `Открыть прогноз: ${day(entry.period.through)}`,
          onClick: () => open(entry.forecastId) }, "Открыть прогноз"),
      } })) }],
    }) : h(EmptyState, null, "Сроки появятся после сохранения прогнозов по подтверждённым профилям."),
    entries.length > 0 && h(Disclosure, { label: "Источники сроков" },
      h("p", null, "Нормативные даты рассчитаны по правилам. Опубликованные даты сверены с календарём AEAT."),
      ...entries.map(entry => h("div", { key: entry.forecastId },
        h("p", null, `${day(entry.period.through)} · правила ${entry.version}, проверено ${entry.checkedOn}`),
        h(Deadline, { deadline: entry.deadline }),
        h(Sources, { sources: entry.sources })))),
  );
}

export function ForecastDetails({ forecast }: { forecast: Forecast }) {
  const { profile, result, correction, scenario, dataSource, dataGaps } = forecast;
  const { verification } = profile;
  const explanations = [...new Set([...dataGaps, ...result.issues.map(explain)])];
  return h("div", { className: "ledger-tax-grid" },
    h("section", { className: "ledger-tax-card" },
      h("h2", null, "Сроки и проверка"),
      result.period && h("p", null, `Период: ${result.period.from} — ${result.period.through}`),
      result.forms.length > 0 && h("p", null, `Модели ${result.forms.join(", ")}`),
      result.deadline ? h(Deadline, { deadline: result.deadline }) : h("p", null, "Срок по этому расчёту отсутствует."),
      h("h3", null, "Подтверждение gestoría"),
      verification ? h("p", null, `${verification.checkedOn} · ${verification.gestor} · ${verification.reference}`)
        : h("p", null, "Для этой версии основание подтверждения не записано."),
    ),
    h("section", { className: "ledger-tax-card" },
      h("h2", null, "Источники прогноза"),
      h("p", null, dataSource ?? "Источник финансовых данных отсутствует."),
      scenario && h("div", null,
        h("p", null, `Сценарий: ${scenario.reason}`),
        scenario.incomeDeltaMinor !== undefined && h("p", null, `Изменение доходов: ${money(scenario.incomeDeltaMinor)}`),
        scenario.expenseDeltaMinor !== undefined && h("p", null, `Изменение расходов: ${money(scenario.expenseDeltaMinor)}`)),
      correction && h("p", null, `Ручная корректировка: ${money(correction.amountMinor)} · ${correction.reason}`),
      h("p", null, `Версия правил ${result.rule.version} · проверено ${forecast.checkedOn}`),
      h(Sources, { sources: result.rule.sources }),
      explanations.length > 0 && h("div", null,
        h("h3", null, result.applicability === "not-applicable" ? "Применимость расчёта" : "Что мешает расчёту"),
        h("ul", null, ...explanations.map(explanation => h("li", { key: explanation }, explanation)))),
    ),
  );
}

/** Forecast, reserve and payment of the shown forecast, and comparable saved versions, on the overview's bar chart. */
export function ForecastCharts({ forecast, saved, versions, payment }: {
  forecast: Forecast;
  saved?: SavedForecast;
  versions: readonly SavedForecast[];
  payment?: Comparison;
  paymentModel?: string;
}) {
  const { period } = forecast.result;
  const label = period ? `${day(period.from)} — ${day(period.through)}` : day(forecast.selection.on);
  const [estimate, reserve, paid] = taxAmounts(forecast, payment);
  const alternatives = saved ? comparableVersions(saved, versions) : [];
  const value = (series: string, minor: string | null) => ({ series, minor: minor && BigInt(minor) > 0n ? minor : "0", label: money(minor) });
  const groups = [
    { id: "forecast", label, values: [value("forecast", estimate), value("reserve", reserve), value("paid", paid)] },
    ...alternatives.map(version => ({ id: version.id, label: versionLabel(version),
      values: [value("forecast", version.result.estimate?.amountMinor ?? null), value("reserve", version.reserveMinor), value("paid", null)] })),
  ];
  return h(BarChart, {
    title: "Расчёт, резерв и оплата",
    caption: [profileLabel(forecast.profile), forecast.scenario?.reason, alternatives.length ? "со сравнимыми версиями" : undefined].filter(Boolean).join(" · "),
    series: [{ id: "forecast", label: "Расчёт" }, { id: "reserve", label: "Резерв" }, { id: "paid", label: "Фактическая оплата" }],
    groups, rowTitle: "Период", tick: minor => money(minor).replace(/,00(?=\u00a0€)/, ""), empty: "У прогноза нет сумм для графика.",
  });
}

export function PaymentDetails({ comparison }: { comparison: Comparison }) {
  return h("section", { className: "ledger-tax-card" },
    h("h2", null, "Сверка с архивом AEAT"),
    comparison.payments.length ? h("div", null,
      h("p", null, "Оплата минус оценка ядра"),
      h("strong", null, money(comparison.differenceMinor)),
      h("ul", { className: "ledger-tax-list" }, ...comparison.payments.map(payment => h("li", { key: payment.id },
        h("p", null, h(DateValue, { value: payment.paidOn }), ` · ${money(payment.minor)} · ${payment.reference}`),
        payment.linkReason && h("p", null, payment.linkReason),
        h("p", null, payment.bank ? `Списание подтверждено · ${payment.bank.reason}` : "Банковское списание не подтверждено."),
      ))),
    ) : h("p", null, "В архиве отсутствуют подтверждающие документы об оплате."),
  );
}
