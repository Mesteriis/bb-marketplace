import { TaxForecastDisclosure } from "../disclosure/index.ts";
import { useContext } from "react";
import { LedgerContentHeading } from "../shell/content-heading.ts";
import { createElement as h, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { selection as selectionSchema, type SavedForecast, type Selection } from "../../core/tax-planning/model.ts";
import type { Comparison, Forecast, TaxPlanningScreenProps } from "./contracts.ts";
import { acceptsScenario, euroMinor, field, fieldValue, money, option, profileLabel, useAction, useWriteId } from "./controls.ts";
import { ProfileConfirmation, ScenarioEditor, verifiedProfile } from "./editors.ts";
import { ProfileClosure, TaxNotices, TaxPaymentActions } from "./follow-up.tsx";
import { Calendar, ForecastCharts, PaymentDetails } from "./results.ts";
import { versionLabel } from "./amounts.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { Notice } from "../kit/notice.tsx";
import "./screen.css";

export type { TaxPeriodOption, TaxPlanningData, TaxPlanningOperations, TaxPlanningScreenProps } from "./contracts.ts";

type View = { kind: "preview"; forecast: Forecast } | { kind: "saved"; forecast: SavedForecast };

export function TaxPlanningScreen(props: TaxPlanningScreenProps) {
  const { data } = props;
  const titleTag = useContext(LedgerContentHeading);
  return h("div", { className: "ledger-tax" },
    h("header", null, h(titleTag, null, "Налоговое планирование"),
      h("p", null, "Прогноз, резерв, фактические платежи и сроки по Autoname.")),
    data.status === "loading" && h("p", { role: "status" }, "Загрузка налогового планирования…"),
    data.status === "error" && h(Notice, { tone: "error", children: data.message }),
    data.status === "ready" && h(Planning, { ...props, data, key: props.taxpayerId }),
  );
}

function Planning({ taxpayerId, data, periods, operations, newId }: TaxPlanningScreenProps & {
  data: Extract<TaxPlanningScreenProps["data"], { status: "ready" }>;
}) {
  const [profileId, setProfileId] = useState("");
  const [on, setOn] = useState("");
  const [component, setComponent] = useState<Selection["component"]>();
  const [scenarioId, setScenarioId] = useState("");
  const [view, setView] = useState<View>();
  const [model, setModel] = useState("");
  const [reconciliation, setReconciliation] = useState<{
    id: string; model?: string; comparison: Comparison;
  }>();
  const comparisonRequest = useRef(0);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const focusVersion = useRef(false);
  useEffect(() => {
    if (view?.kind === "saved" && focusVersion.current) {
      focusVersion.current = false;
      resultHeading.current?.focus();
    }
  }, [view]);
  const action = useAction();
  const writeId = useWriteId(newId);
  const { write } = operations;
  const { moreVersions } = data;

  const profiles = data.profiles.filter(item => item.taxpayerId === taxpayerId);
  const confirmed = profiles.filter(item => item.verification);
  const selected = confirmed.find(item => item.id === profileId);
  const annual = selected?.regime.rule === "vat-annual";
  const availablePeriods = selected ? periods.filter(period =>
    period.on >= selected.startsOn && (!selected.endsBefore || period.on < selected.endsBefore)) : [];
  const selectedOn = availablePeriods.some(period => period.on === on) ? on : "";
  const scenarios = selected ? data.scenarios.filter(item => item.taxpayerId === taxpayerId
    && acceptsScenario(item, selected, component)) : [];
  const selectedScenario = scenarios.find(item => item.id === scenarioId);
  const canPreview = !!(selected && selectedOn && (!annual || component));
  const versions = data.versions.filter(version => version.selection.taxpayerId === taxpayerId);
  const saved = view?.kind === "saved" ? view.forecast : undefined;
  const forms = saved?.result.forms ?? [];
  const annualComparison = saved?.result.rule.id === "vat-annual" && forms.length === 0 && !!saved.result.deadline;
  const canCompare = !!(saved?.result.basis.kind === "confirmed" && saved.result.period && (forms.length || annualComparison));
  const paymentModel = forms.length === 1 ? forms[0] : model || undefined;

  const payment = reconciliation && reconciliation.id === saved?.id && reconciliation.model === paymentModel
    ? reconciliation.comparison : undefined;

  function clearReconciliation() {
    comparisonRequest.current++;
    setReconciliation(undefined);
  }

  function clearResult() {
    setView(undefined);
    clearReconciliation();
    setModel("");
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canPreview) return;
    void action.run(async () => {
      clearResult();
      const input = {
        taxpayerId, profileId: selected.id, on: selectedOn,
        ...(annual ? { component } : {}),
        ...(selectedScenario ? { scenarioId: selectedScenario.id } : {}),
      };
      setView({ kind: "preview", forecast: await operations.preview(selectionSchema.parse(input)) });
    });
  }

  function saveVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!write || view?.kind !== "preview") return;
    const fields = new FormData(event.currentTarget);
    const { forecast } = view;
    void action.run(async () => {
      const amount = fieldValue(fields, "reserve");
      const reason = fieldValue(fields, "reason");
      if ((amount || reason) && (!amount || !reason)) throw new Error("Укажите сумму и основание ручного резерва.");
      const correction = amount ? { amountMinor: euroMinor(amount), reason } : undefined;
      const selection = selectionSchema.safeParse({ ...forecast.selection, ...(correction ? { correction } : {}) });
      if (!selection.success) throw new Error("Проверьте параметры прогноза и основание резерва.");
      const record = await write.saveForecast({ ...selection.data, id: writeId.idFor(selection.data) });
      writeId.clear();
      focusVersion.current = true;
      setView({ kind: "saved", forecast: record });
      return "Версия прогноза сохранена.";
    });
  }

  function openVersion(id: string) {
    void action.run(async () => {
      clearResult();
      const record = await operations.getForecast({ id });
      if (record?.selection.taxpayerId !== taxpayerId) throw new Error("Версия прогноза не найдена.");
      focusVersion.current = true;
      setView({ kind: "saved", forecast: record });
    });
  }

  function comparePayment() {
    if (!saved || !canCompare) return;
    void action.run(async () => {
      clearReconciliation();
      await refreshPayment({ id: saved.id, ...(paymentModel ? { model: paymentModel } : {}) });
    });
  }

  async function refreshPayment(selection: { id: string; model?: string }) {
    const request = ++comparisonRequest.current;
    const comparison = await operations.compare(selection);
    if (request === comparisonRequest.current) setReconciliation({ ...selection, comparison });
  }

  return h("div", { className: "ledger-tax-body", "aria-busy": action.busy },
    !write && h("p", { className: "ledger-tax-tag" }, "Только просмотр"),
    h("form", { onSubmit: preview, className: "ledger-tax-card ledger-tax-form" },
      h("fieldset", { disabled: action.busy, className: "ledger-tax-fields" },
        h("legend", null, "Параметры прогноза"),
        field("Подтверждённый профиль", id => h("select", {
          id, value: selected?.id ?? "", required: true,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => {
            setProfileId(event.currentTarget.value);
            setOn("");
            setComponent(undefined);
            setScenarioId("");
            clearResult();
          },
        }, option("", "Выберите профиль"), ...confirmed.map(item => option(item.id, profileLabel(item))))),
        field("Период", id => h("select", {
          id, value: selectedOn, required: true, disabled: availablePeriods.length === 0,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => { setOn(event.currentTarget.value); clearResult(); },
        }, option("", "Выберите период"), ...availablePeriods.map(period => option(period.on, period.label)))),
        annual && field("Вид расчёта IVA", id => h("select", {
          id, value: component ?? "", required: true,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => {
            const value = event.currentTarget.value;
            setComponent(value === "advance" || value === "balance" ? value : undefined);
            setScenarioId("");
            clearResult();
          },
        }, option("", "Выберите вид расчёта"), option("advance", "Аванс за выбранный месяц"), option("balance", "Итоговый расчёт"))),
        field("Сценарий", id => h("select", {
          id, value: selectedScenario?.id ?? "", disabled: !selected,
          onChange: (event: ChangeEvent<HTMLSelectElement>) => { setScenarioId(event.currentTarget.value); clearResult(); },
        }, option("", "Базовый прогноз"), ...scenarios.map(item => option(item.id, item.reason)))),
        h("div", null, h(Button, { rank: "primary", type: "submit", disabled: !canPreview }, "Рассчитать")),
      ),
      !confirmed.length && h(EmptyState, null, write
        ? "Для прогноза нужен профиль режима, подтверждённый gestoría. Подтвердите профиль в блоке «Подтверждение gestoría» ниже."
        : "Для прогноза нужен профиль режима, подтверждённый gestoría. Подтвердить его можно с правом записи налогового планирования."),
      selected && !availablePeriods.length && h(EmptyState, null, "У выбранного профиля нет периодов в этом году: выберите другой год в строке над разделом."),
    ),
    action.busy && h("p", { role: "status" }, "Выполняется запрос…"),
    action.feedback,
    view && h("div", { className: "ledger-tax-result" },
      h("h2", { ref: resultHeading, tabIndex: -1 }, saved ? "Версия прогноза · " + versionLabel(saved) : "Предпросмотр прогноза"),
      h("p", null, profileLabel(view.forecast.profile)),
    ),
    h(Metrics, { label: "Сводка прогноза", items: [
      { id: "estimate", label: "Оценка ядра", value: money(view?.forecast.result.estimate?.amountMinor), note: "Расчёт по выбранной версии налоговых правил" },
      { id: "reserve", label: "Резерв", value: money(view?.forecast.reserveMinor), tone: view ? "warning" : undefined,
        note: view?.forecast.correction ? "С учётом ручной корректировки" : "Плановая сумма к резервированию" },
      { id: "paid", label: "Фактическая оплата", value: money(payment?.paidMinor), tone: payment ? "success" : undefined, note: "По документам из архива AEAT" },
    ] }),
    view && h(ForecastCharts, { forecast: view.forecast, saved, versions, payment, paymentModel }),
    view && h(TaxForecastDisclosure, { forecast: view.forecast }),
    write && view?.kind === "preview" && h("form", { className: "ledger-tax-card ledger-tax-form", onSubmit: saveVersion },
      h("fieldset", { disabled: action.busy, className: "ledger-tax-fields" },
        h("legend", null, "Новая версия прогноза"),
        view.forecast.result.estimate && field("Ручной резерв, €", id => h("input", { id, name: "reserve", inputMode: "decimal", maxLength: 34 })),
        view.forecast.result.estimate && field("Основание резерва", id => h("input", { id, name: "reason", maxLength: 500 })),
        h("div", null, h(Button, { rank: "secondary", type: "submit" }, "Сохранить версию")),
      )),
    canCompare && h("div", { className: "ledger-tax-card ledger-tax-fields" },
      forms.length > 1 && field("Модель AEAT для сверки", id => h("select", {
          id, value: model, disabled: action.busy,
        onChange: (event: ChangeEvent<HTMLSelectElement>) => { setModel(event.currentTarget.value); clearReconciliation(); },
      }, option("", "Выберите модель"), ...forms.map(form => option(form, form)))),
      h("div", null, h(Button, { rank: "secondary", onClick: comparePayment, disabled: action.busy || (!annualComparison && !paymentModel) }, "Сверить оплату")),
    ),
    payment && h(PaymentDetails, { comparison: payment }),
    saved && canCompare && operations.payments && (annualComparison || (paymentModel && payment)) && (() => {
      const selection = { id: saved.id, ...(paymentModel ? { model: paymentModel } : {}) };
      return h(TaxPaymentActions, { key: JSON.stringify(selection), selection, payment, annual: annualComparison,
        operations: operations.payments, refresh: () => refreshPayment(selection) });
    })(),
    // The deadlines table takes the full width; reminders and saved versions sit side by side below it.
    h(Calendar, { entries: data.calendar, open: openVersion, busy: action.busy }),
    h("div", { className: "ledger-tax-grid" },
      data.notices && h(TaxNotices, { notices: data.notices, acknowledge: write?.acknowledge }),
      h("section", { className: "ledger-tax-card", "aria-label": "Версии прогноза" },
        h("h2", null, "Версии прогноза"),
        versions.length ? h(DataTable, {
          label: "Версии прогноза",
          columns: [{ key: "version", label: "Версия" }, { key: "action", label: "Действия", align: "end" }],
          groups: [{ id: "versions", rows: versions.map(item => ({ id: item.id, muted: false, cells: {
            version: item.id === saved?.id ? h("strong", null, versionLabel(item)) : versionLabel(item),
            action: h(Button, { rank: "quiet", disabled: action.busy, "aria-current": item.id === saved?.id ? "true" : undefined,
              "aria-label": versionLabel(item), onClick: () => openVersion(item.id) }, item.id === saved?.id ? "Открыта" : "Открыть"),
          } })) }],
        }) : h(EmptyState, null, "Сохранённых версий пока нет."),
        moreVersions && h("div", null, h(Button, { rank: "quiet", disabled: action.busy, onClick: () => void action.run(moreVersions) },
          "Загрузить ещё версии")),
      ),
    ),
    // The editors are folded one under another, so an opened form keeps the screen's width.
    write && h("div", { className: "ledger-tax-body" },
      h(ProfileConfirmation, {
        profiles: profiles.filter(item => !item.verification), busy: action.busy,
        save: input => action.run(async () => {
          await write.saveProfile(verifiedProfile(input));
          return "Подтверждение gestoría сохранено.";
        }),
      }),
      write.closeProfile && h(ProfileClosure, { taxpayerId, profiles, save: write.closeProfile }),
      h(ScenarioEditor, { taxpayerId, newId, busy: action.busy, save: async input => { await write.saveScenario(input); } }),
    ),
  );
}
