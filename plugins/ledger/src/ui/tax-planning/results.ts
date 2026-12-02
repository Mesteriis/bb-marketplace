import { createElement as h, useId } from "react";
import type { SavedForecast } from "../../core/tax-planning/model.ts";
import type { CalendarEntry, Comparison, Forecast } from "./contracts.ts";
import { AmountChart, type ChartColumn } from "../insights/amount-chart.ts";
import { comparableVersions, taxAmounts } from "../insights/tax.ts";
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

export function Metric({ title, value, note, accent }: { title: string; value?: string | null; note: string; accent?: boolean }) {
  const titleId = useId();
  return h("section", { className: `ledger-tax-card ledger-tax-metric${accent ? " ledger-tax-accent" : ""}`, "aria-labelledby": titleId },
    h("h2", { id: titleId }, title), h("strong", null, money(value)), h("p", null, note));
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

export function Calendar({ entries, open, busy }: {
  entries: readonly CalendarEntry[];
  open: (id: string) => void;
  busy: boolean;
}) {
  return h("section", { className: "ledger-tax-card" },
    h("h2", null, "Налоговый календарь"),
    h("p", null, "Нормативные даты рассчитаны по правилам. Опубликованные даты сверены с календарём AEAT."),
    entries.length ? h("ul", { className: "ledger-tax-list" }, ...entries.map(entry =>
      h("li", { key: entry.forecastId },
        h("h3", null, `${entry.period.from} — ${entry.period.through}`),
        h("p", null, entry.forms.length ? `Модели ${entry.forms.join(", ")}` : "Без опубликованного номера формы"),
        h(Deadline, { deadline: entry.deadline }),
        h("details", null, h("summary", null, "Источники срока"),
          h("p", null, `Правила ${entry.version}, проверено ${entry.checkedOn}`),
          h(Sources, { sources: entry.sources })),
        h("button", { type: "button", disabled: busy, onClick: () => open(entry.forecastId) }, "Открыть прогноз из календаря"),
      ))) : h("p", null, "Сроки появятся после сохранения прогнозов по подтверждённым профилям."),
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

const forecastColumns = [
  { label: "Расчёт", series: "forecast" },
  { label: "Резерв", series: "threshold" },
] as const satisfies readonly ChartColumn[];

export function ForecastCharts({ forecast, saved, versions, payment, paymentModel }: {
  forecast: Forecast;
  saved?: SavedForecast;
  versions: readonly SavedForecast[];
  payment?: Comparison;
  paymentModel?: string;
}) {
  const { period } = forecast.result;
  const label = period ? `${period.from} — ${period.through}` : forecast.selection.on;
  const alternatives = saved ? comparableVersions(saved, versions) : [];
  const columns = [
    ...forecastColumns,
    { label: payment && paymentModel ? `Фактическая оплата · ${paymentModel}` : "Фактическая оплата", series: "actual" },
    { label: "Оплата минус расчёт" },
    { label: "Остаток к уплате" },
  ] as const satisfies readonly ChartColumn[];
  return h("div", { className: "ledger-tax-body" },
    h(AmountChart, {
      title: "Расчёт, резерв и оплата",
      note: [profileLabel(forecast.profile), label, forecast.scenario?.reason].filter(Boolean).join(" · "),
      rowTitle: "Период", columns, format: money,
      rows: [{ id: "forecast", label, values: taxAmounts(forecast, payment) }],
    }),
    saved && alternatives.length > 0 && h(AmountChart, {
      title: "Сравнение версий",
      note: "Сохранённые прогнозы одного профиля и сопоставимых периодов.",
      rowTitle: "Версия", columns: forecastColumns, format: money,
      rows: [saved, ...alternatives].map((version, index) => ({
        id: version.id,
        label: index === 0 ? `Выбрана · ${versionLabel(version)}` : versionLabel(version),
        values: [version.result.estimate?.amountMinor ?? null, version.reserveMinor],
      })),
    }),
  );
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
