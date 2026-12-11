// «Налоги», the area's first page: a digest of the year's taxes read from the cashflow — the tax target of model 130,
// «Отложить в этом месяце» and the lines of the envelope «Налоги». The page counts nothing itself.
import type { CashflowView } from "../../core/cashflow/contract.ts";
import { coverage, overdueText, setAsideText } from "../cashflow/model.ts";
import { amount } from "../kit/money.ts";

/** Where a row of the calendar is explained: the tax target of «Конверты» or the IVA of «Налоги Испании». */
export type TaxHomeTarget = "cashflow" | "spainTax";
export interface TaxHomeView {
  tag: string;
  figures: { id: "reserved" | "due" | "paid"; label: string; value: string; note: string }[];
  calendar: { label: string; value: string; tone: "error" | "warning" | "neutral"; target: TaxHomeTarget }[];
  coverage: { percent: number | null; text: string; overdue: string | null; rows: [string, string][] } | null;
  /** Russia's line: why there is nothing of it here. */
  russia: string | null;
}

const noData = "нет данных";
const eur = (minor: string) => amount(minor, "EUR");

export function taxHome(view: CashflowView): TaxHomeView {
  const target = view.taxTarget;
  const aside = view.setAside;
  const lines = view.spain.envelopes.find(row => row.id === "taxes")?.lines ?? [];
  return {
    // Every tax figure is an estimate until the gestoría confirms the regime.
    tag: "Оценка, ждёт бухгалтера",
    figures: [
      // No «Отложить в этом месяце» in the cashflow means the advances cannot be counted — not that there are none.
      !aside ? { id: "reserved", label: "Зарезервировано", value: "не считается", note: "Авансы Modelo 130 не считаются: нет данных для расчёта" }
        : aside.reservedMinor === null ? { id: "reserved", label: "Зарезервировано", value: noData, note: "Нет остатка счетов autónomo: загрузите выписку" }
        : { id: "reserved", label: "Зарезервировано", value: eur(aside.reservedMinor), note: "На счетах autónomo, в пределах нужного к сроку" },
      { id: "due", label: "Прогноз к уплате", value: target.dueMinor === null ? "не считается" : eur(target.dueMinor), note: `Modelo 130 · до конца ${target.year} года` },
      { id: "paid", label: "Уплачено за год", value: target.paidKnown ? eur(target.paidMinor) : "нет данных об уплате",
        note: target.otherPaidMinor === "0" ? "Авансы Modelo 130" : `Другие налоговые платежи, не отнесены к 130: ${eur(target.otherPaidMinor)}` },
    ],
    calendar: lines.map(line => ({
      label: line.label, value: line.minor === null ? noData : eur(line.minor),
      tone: line.label.startsWith("Не внесено") ? "error" : line.label.startsWith("Требует сверки") || line.label.startsWith("К уплате") ? "warning" : "neutral",
      target: line.label.startsWith("IVA") ? "spainTax" : "cashflow",
    })),
    coverage: aside && {
      percent: coverage(aside), text: setAsideText(aside), overdue: overdueText(aside),
      rows: [
        ["Отложено", aside.reservedMinor === null ? noData : eur(aside.reservedMinor)], ["Нужно к сроку", eur(aside.neededMinor)],
        ...aside.overdueMinor === "0" ? [] : [["Просрочено", eur(aside.overdueMinor)] as [string, string]],
        ["Откладывать в месяц", eur(aside.monthlyMinor)],
      ],
    },
    russia: view.russia.note,
  };
}
