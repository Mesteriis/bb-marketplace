import { currencyPlaces } from "../../core/money.ts";
import { calculationTotal } from "../../core/billing/calculation.ts";
import { createElement as h, useState } from "react";
import type { z } from "zod";
import type { billingSchemas } from "../../core/billing/contracts.ts";
import { card, money } from "../expense-reconciliation/controls.ts";
import { accessStatus, button, details, resourceStatus, useScreenAction, type Access, type Resource } from "./controls.ts";

type Selection = z.infer<(typeof billingSchemas)["billing.preview"]["input"]>;
type Preview = z.infer<(typeof billingSchemas)["billing.preview"]["output"]>;
type CloseInput = z.infer<(typeof billingSchemas)["billing.close"]["input"]>;
type Saved = z.infer<(typeof billingSchemas)["billing.close"]["output"]>;

export interface MonthCloseProps {
  access: Access;
  data: Resource<
    /** `lastWorkingDay` is null while the month's production calendar is unconfirmed. */
    | { kind: "unverified-rate"; lastWorkingDay: string | null }
    | { kind: "preview"; selection: Selection; preview: Preview; latest: Saved | null }
  >;
  projectName: (id: string) => string;
  closeAllowed?: boolean;
  onClose: (input: CloseInput) => Promise<Saved>;
}

export function MonthClose({ access, data, ...props }: MonthCloseProps) {
  if (access !== "allowed") return accessStatus(access);
  if (data.status !== "ready") return resourceStatus(data);
  if (data.value.kind === "unverified-rate") {
    const { lastWorkingDay } = data.value;
    return card("Готовность к закрытию", h("p", { role: "alert" }, "Курс не подтверждён"),
      lastWorkingDay === null
        ? h("p", null, "Курс ЦБ на последний рабочий день месяца нужно подтвердить вручную: "
          + "производственный календарь за этот месяц не подтверждён.")
        : h("p", null, `Официальный курс ЦБ на последний рабочий день месяца (${lastWorkingDay}) `
          + "не получен автоматически или не прошёл проверку."),
      h("p", null, lastWorkingDay === null
        ? "Подтвердите курс вручную: укажите последний рабочий день месяца, источник календаря и курс ЦБ на эту дату."
        : "Подтвердите курс вручную: укажите источник котировок и курс ЦБ на эту дату."));
  }
  const { selection, preview, latest } = data.value;
  return h(CalculatedMonth, {
    key: JSON.stringify([selection, preview.savedVersion, preview.digest]), selection, preview, latest, ...props,
  });
}

function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [hours && `${hours} ч`, minutes && `${minutes} мин`, seconds % 60 && `${seconds % 60} с`].filter(Boolean).join(" ");
}

function CalculatedMonth({ selection, preview, latest, projectName, closeAllowed = true, onClose }: Omit<MonthCloseProps, "data" | "access"> & {
  selection: Selection; preview: Preview; latest: Saved | null;
}) {
  const action = useScreenAction();
  const [confirmed, setConfirmed] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  if (action.denied) return accessStatus("denied");
  const { calculation: calc, savedVersion, changed, digest } = preview;
  const late = savedVersion > 0 && changed;
  const closed = saved !== null || (savedVersion > 0 && !changed);
  const direct = calc.kind === "calculated_direct";
  const { minor: total, currency } = calculationTotal(calc);
  const workCurrency = direct ? currency : "RUB";
  const workPlaces = currencyPlaces(workCurrency);
  const places = currencyPlaces(currency);
  const previous = latest && calculationTotal(latest.calculation);
  return h("div", { className: "ledger-billing-grid ledger-month-close" },
    card(`Расчёт · ${calc.month}`,
      h("div", { className: "ledger-billing-table" }, h("table", null,
        h("thead", null, h("tr", null,
          ...["Проект", "Время × ставка", "Сумма"].map(label => h("th", { key: label, scope: "col" }, label)))),
        h("tbody", null, calc.lines.map(line => h("tr", { key: line.projectId },
          h("th", { scope: "row" }, projectName(line.projectId)),
          h("td", null, line.rates.map(({ rate, seconds }) => h("div", { key: rate.id },
            h("span", null, duration(seconds)), " × ", h("span", null, `${money(rate.minor, rate.currency, workPlaces)}/ч`)))),
          h("td", null, money("minor" in line ? line.minor : line.rubMinor, workCurrency, workPlaces))))),
        h("tfoot", null, h("tr", null, h("th", { scope: "row", colSpan: 2 }, "Итого за работы"), h("td", null, money(direct ? calc.servicesMinor : calc.servicesRubMinor, workCurrency, workPlaces)))))),
      !calc.lines.length && h("p", null, "За период нет часов к оплате."),
      details([
        ...(!direct ? [[`Работы в ${currency}`, money(calc.servicesEurMinor, currency, places)] as const] : []),
        ["Компенсации", money(direct ? calc.compensationMinor : calc.compensationEurMinor, currency, places)],
        ["Сумма к подтверждению", h("strong", null, money(total, currency, places))],
      ])),
    card("Готовность к закрытию",
      !direct && details([
        ["Курс EUR", `${calc.fx.rates.EUR.value} RUB за ${calc.fx.rates.EUR.nominal} EUR`],
        ["Источник курса", `${calc.fx.source} · ${calc.fx.date} · ${calc.fx.calendarSource}`],
        ["Договорная надбавка", `${calc.contract.eurSurcharge} RUB/EUR · ${calc.contract.surchargeSource}`],
        ["Согласованный курс (RUB/EUR)", `${calc.effectiveEurRate.numerator} / ${calc.effectiveEurRate.denominator}`],
        ...(calc.fx.status === "confirmed" ? [["Ручное подтверждение", `${calc.fx.reason} · ${calc.fx.confirmedBy} · ${calc.fx.confirmedAt}`] as const] : []),
      ]),
      late && !closed && h("div", { className: "ledger-billing-notice" }, h("h3", null, "Поздние поправки"),
        h("p", null, `Закрытая версия ${savedVersion} сохранится. Подтверждение создаст новую версию.`),
        previous && h("p", null, `Сумма закрытой версии: ${money(previous.minor, previous.currency, currencyPlaces(previous.currency))}.`,
          previous.currency === currency && ` Изменение: ${money((BigInt(total) - BigInt(previous.minor)).toString(), currency, places)}.`)),
      closed ? h("p", { role: "status" }, `Месяц закрыт · версия ${saved?.version ?? savedVersion}`)
        : h("div", { className: "ledger-billing-actions" },
          !closeAllowed && h("p", null, "Завершите открытые проверки месяца."),
          h("label", null, h("input", { type: "checkbox", checked: confirmed, disabled: action.busy,
            onChange: (event: { target: HTMLInputElement }) => setConfirmed(event.target.checked) }), "Подтверждаю сумму расчёта"),
          button(late ? "Подтвердить поправки" : "Подтвердить сумму", () => {
            if (!confirmed || !closeAllowed) return;
            void action.run(async () => {
              setSaved(await onClose({ ...selection, expectedVersion: savedVersion, expectedDigest: digest }));
            });
          }, !confirmed || !closeAllowed || action.busy)),
      action.feedback));
}
