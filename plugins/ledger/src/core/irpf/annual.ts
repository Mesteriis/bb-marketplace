// The annual estimate of model 100 for a year, the Spanish part: the net income of the activity, gastos de difícil
// justificación, the general base less the personal minimum by the State's and Catalonia's scales, less the advances of
// model 130 filed in the AEAT archive and withholdings. The income from Russia never enters it; when the owner turns it
// on for the year, it is a separate reference line (art. 80 LIRPF credit, a contour). An estimate waiting for PBA.
import { simplifiedAllowance } from "../tax-forecast/irpf.ts";
import { ratio } from "../tax-forecast/money.ts";
import { euro, romanQuarter } from "../spain-tax/text.ts";
import type { residenceFor } from "../spain-tax/residence.ts";
import type { AnnualView } from "./contract.ts";
import { cuotaIntegra, cuotaOf, scalesFor, type Scale } from "./scales.ts";
import type { IrpfYearSettings } from "./settings.ts";

export type AnnualQuarter = { quarter: number; filedMinor: string | null; estimateMinor: string | null; state: string };
export type AnnualInput = {
  year: number; residence: ReturnType<typeof residenceFor>; settings: IrpfYearSettings; method: "normal" | "simplified";
  /** Paid invoices to clients in EUR of the year (as the tax target counts them). */
  incomeMinor: string;
  /** IRPF deductions of the year: expenses and depreciation. */
  expensesMinor: string;
  /** Model 130 of the year by quarter (the tax target's). */
  quarters: readonly AnnualQuarter[];
  /** What makes the deductions incomplete (a conflict of escaso valor versions). */
  issues?: readonly string[];
  /** ЭКОС of the year from the payslips in euros (Bank of Russia rate); without it the owner's figures of the year. */
  foreignWork?: { incomeMinor: string; taxMinor: string; source: string; complete: boolean } | null;
};

/** Other expenses of work income (art. 19.2.f LIRPF), for the Russian reference line. */
const workExpensesMinor = 200_000n;

export const annualAssumptions = [
  "Испанская часть: доход деятельности — оплаты счетов клиентам в EUR; вычеты — модель вычетов IRPF и амортизация (срез B).",
  "Gastos de difícil justificación 2026: 10 % чистого дохода, не больше 3 000 € (DA 67 LIRPF; AEAT связывает 10 % для 2026 и с RDL 22/2026; RDL 43/2026 ждёт convalidación в Конгрессе) — ждёт PBA, перепроверить после convalidación.",
  "Reducciones ст. 32.2 LIRPF и семейные минимумы не применяются; mínimo personal 5 550 € (ст. 57 LIRPF).",
  "Шкалы 2026: государственная (ст. 63 LIRPF) и Cataluña (ст. 611-1 libro sexto Codi tributari, Decret-llei 5/2025).",
  "Авансы — поданные 130 года из архива AEAT (сумма платежей); неподанные кварталы не вычитаются.",
  "Удержания — поле владельца (по умолчанию 0: клиенты не удерживают IRPF).",
  "Доход из России: справочные итоги с зачётом ст. 80 LIRPF и без него; основной итог меняется только при «Учитывать в расчётах» года с выбранным вариантом. Зачёт под вопросом: договор Испания–Россия (ст. 15) облагает такую зарплату только в Испании, Россия приостановила статьи договора (Указ № 585) — ждёт юристов.",
];

const zeroScale = (label: string) => ({ label, scaleMinor: "0", minimumScaleMinor: "0", cuotaMinor: "0" });

export function annualEstimate(input: AnnualInput): AnnualView {
  const { year, residence, settings } = input;
  const income = BigInt(input.incomeMinor);
  const expenses = BigInt(input.expensesMinor);
  const previous = income - expenses;
  const allowance = input.method === "simplified" ? simplifiedAllowance(previous, year, 4) : 0n;
  const net = previous - allowance;
  const base = net > 0n ? net : 0n;
  const withholding = BigInt(settings.withholdingMinor);

  const advances = input.quarters.map(row => ({
    quarter: row.quarter, filedMinor: row.filedMinor, estimateMinor: row.estimateMinor,
    note: row.filedMinor !== null ? null
      : row.state === "before_start" ? "До начала деятельности."
      : row.estimateMinor !== null && row.estimateMinor !== "0" ? `Ещё не подан: оценка ${euro(row.estimateMinor)} — не вычтена.`
      : "Ещё не подан.",
  }));
  const advancesTotal = advances.reduce((sum, row) => sum + BigInt(row.filedMinor ?? "0"), 0n);
  const scales = scalesFor(year);
  const minimum = scales?.minimumMinor ?? 0n;
  const residenceView = { country: residence.country, source: residence.source, includeForeign: residence.includeForeign, stored: residence.stored };
  const common = {
    year, review: "needs_review" as const, residence: residenceView,
    incomeMinor: income.toString(), expensesMinor: expenses.toString(), netPreviousMinor: previous.toString(),
    allowanceMinor: allowance.toString(), netMinor: net.toString(), baseMinor: base.toString(), minimumMinor: minimum.toString(),
    advancesMinor: advancesTotal.toString(), withholdingMinor: withholding.toString(), advances, assumptions: annualAssumptions,
  };
  const notes: string[] = [];
  if (residence.es.status !== "resident") {
    return { ...common, status: "non_resident", state: zeroScale("Estatal"), region: zeroScale("Cataluña"), cuotaMinor: null,
      resultMinor: null, lines: [], foreign: { state: "off" },
      notes: [`Налоговое резидентство ${year}: не резидент Испании — модель 100 как резидент не считается (${residence.source}).`] };
  }
  if (!scales) {
    return { ...common, status: "unsupported", state: zeroScale("Estatal"), region: zeroScale("Cataluña"), cuotaMinor: null,
      resultMinor: null, lines: [], foreign: { state: "off" },
      notes: [`Шкалы IRPF ${year} года не заведены: годовая оценка не считается — ждёт PBA.`] };
  }
  const scaleOf = (label: string, scale: Scale) => ({ label, scaleMinor: cuotaOf(scale, base).toString(),
    minimumScaleMinor: cuotaOf(scale, minimum < base ? minimum : base).toString(), cuotaMinor: cuotaIntegra(scale, base, minimum).toString() });
  const state = scaleOf("Estatal", scales.state);
  const region = scaleOf("Cataluña", scales.catalonia);
  const cuota = BigInt(state.cuotaMinor) + BigInt(region.cuotaMinor);
  const result = cuota - advancesTotal - withholding;
  const pending = advances.filter(row => row.filedMinor === null && row.estimateMinor !== null && row.estimateMinor !== "0");
  if (pending.length) notes.push(`Не поданы 130 за ${pending.map(row => romanQuarter[row.quarter - 1]).join(", ")} квартал: их авансы не вычтены.`);
  if (!residence.stored) notes.push(residence.source);
  notes.push(...input.issues ?? []);

  const lines = [
    { key: "income", label: "Ingresos de la actividad", minor: income.toString(), note: null },
    { key: "expenses", label: "Gastos deducibles y amortizaciones", minor: expenses.toString(), note: null },
    { key: "previous", label: "Rendimiento neto previo", minor: previous.toString(), note: null },
    { key: "allowance", label: "Provisiones y gastos de difícil justificación", minor: allowance.toString(),
      note: input.method === "simplified" ? "10 %, не больше 3 000 € (DA 67 LIRPF)" : "Только estimación directa simplificada." },
    { key: "net", label: "Rendimiento neto", minor: net.toString(), note: null },
    { key: "base", label: "Base liquidable general", minor: base.toString(), note: null },
    { key: "minimum", label: "Mínimo personal y familiar", minor: minimum.toString(), note: "Только mínimo del contribuyente." },
    { key: "state", label: "Cuota íntegra estatal", minor: state.cuotaMinor, note: null },
    { key: "region", label: "Cuota íntegra autonómica (Cataluña)", minor: region.cuotaMinor, note: null },
    { key: "cuota", label: "Cuota líquida", minor: cuota.toString(), note: "Без вычетов (deducciones) — ждёт PBA." },
    { key: "advances", label: "Pagos fraccionados (modelo 130)", minor: advancesTotal.toString(), note: "Поданные в архиве AEAT." },
    { key: "withholding", label: "Retenciones", minor: withholding.toString(), note: null },
    { key: "result", label: result < 0n ? "Resultado: a devolver" : "Resultado: a ingresar", minor: result.toString(), note: null },
  ];

  // ЭКОС: from the payslips (euros by the Bank of Russia's rate), else the owner's figures. Shown whenever known; it
  // changes the year's result only when «Учитывать в расчётах» is on.
  const figures = input.foreignWork ?? (settings.foreign ? { ...settings.foreign, complete: true } : null);
  let foreign: AnnualView["foreign"] = { state: residence.includeForeign ? "missing" : "off" };
  let main = result;
  {
    if (figures) {
      const gross = BigInt(figures.incomeMinor);
      const workNet = gross > workExpensesMinor ? gross - workExpensesMinor : 0n;
      const baseWith = base + workNet;
      const cuotaWith = cuotaIntegra(scales.state, baseWith, minimum) + cuotaIntegra(scales.catalonia, baseWith, minimum);
      // Art. 80 LIRPF: the lesser of the tax paid abroad and the average effective rate on the part taxed abroad; the
      // average rate as a percentage with two decimals (art. 80.2), in basis points.
      const averageBps = baseWith === 0n ? 0n : ratio(cuotaWith, 10_000n, baseWith);
      const average = ratio(workNet, averageBps, 10_000n);
      const tax = BigInt(figures.taxMinor);
      const credit = tax < average ? tax : average;
      const extra = cuotaWith - credit - cuota;
      // The treaty (art. 15) taxes this salary in Spain only, and Russia suspended its articles (Указ № 585): AEAT may
      // refuse the credit. The variant without it is always shown beside.
      const extraNoCredit = cuotaWith - cuota;
      const variant = residence.includeForeign ? residence.foreignCredit : null;
      foreign = { state: "counted", incomeMinor: figures.incomeMinor, taxMinor: figures.taxMinor, source: figures.source,
        workNetMinor: workNet.toString(), baseWithMinor: baseWith.toString(), cuotaWithMinor: cuotaWith.toString(),
        averageRateBps: Number(averageBps), creditMinor: credit.toString(), extraMinor: extra.toString(), resultWithMinor: (result + extra).toString(),
        noCredit: { extraMinor: extraNoCredit.toString(), resultMinor: (result + extraNoCredit).toString() },
        included: variant !== null, variant, complete: figures.complete };
      if (variant !== null) {
        const counted = variant === "art80" ? credit : 0n;
        main = result + cuotaWith - counted - cuota;
        lines.splice(lines.length - 1, 0,
          { key: "foreign", label: "Rendimientos del trabajo del extranjero (Rusia), cuota adicional", minor: (cuotaWith - cuota).toString(),
            note: "Учтено владельцем («Учитывать в расчётах»)." },
          { key: "credit", label: "Deducción por doble imposición internacional (art. 80 LIRPF)", minor: counted.toString(),
            note: variant === "art80" ? "Вариант владельца: с зачётом — ждёт юристов (договор Испания–Россия, Указ № 585)."
              : "Вариант владельца: без зачёта — налог России может не приниматься к зачёту (договор, ст. 15)." });
        lines[lines.length - 1] = { key: "result", label: main < 0n ? "Resultado: a devolver" : "Resultado: a ingresar", minor: main.toString(),
          note: "С учётом дохода из России." };
        if (!figures.complete) notes.push("Доход из России учтён не полностью (нет листков или курса) — итог неполный.");
      }
    }
  }
  return { ...common, status: "estimated", state, region, cuotaMinor: cuota.toString(), resultMinor: main.toString(), lines, foreign, notes };
}
