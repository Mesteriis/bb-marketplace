// The annual estimate of model 100 for a year, the Spanish part: the net income of the activity, gastos de difícil
// justificación, the general base less the personal minimum by the State's and Catalonia's scales, less the advances of
// model 130 filed in the AEAT archive and withholdings. The income from Russia never enters it; when the owner turns it
// on for the year, it is a separate reference line (art. 80 LIRPF credit, a contour). An estimate waiting for the accountant.
import { simplifiedAllowance } from "../tax-forecast/irpf.ts";
import { ratio } from "../tax-forecast/money.ts";
import { euro, romanQuarter } from "../spain-tax/text.ts";
import type { residenceFor } from "../spain-tax/residence.ts";
import type { AnnualView } from "./contract.ts";
import { cuotaIntegra, cuotaOf, scalesFor, type Scale } from "./scales.ts";
import { filingFor, jointReduction, type FamilyStatus, type FilingKind } from "./family.ts";
import type { IrpfYearSettings } from "./settings.ts";
import { russiaIncludedWarning, russiaIncomeDecision } from "../russia-tax/decision.ts";

export type AnnualQuarter = { quarter: number; filedMinor: string | null; estimateMinor: string | null; state: string;
  /** What is left to pay of the quarter (filed or estimated); absent in older callers. Filed, paid and owed are three facts. */
  unpaidMinor?: string | null;
  /** A 130 declaration of the quarter is in the AEAT archive; with no payment or result its filed sum is not known. */
  declared?: boolean };
export type AnnualInput = {
  year: number; residence: ReturnType<typeof residenceFor>; settings: IrpfYearSettings; method: "normal" | "simplified";
  /**
   * A year closed with an earlier version: its joint base keeps the rule it was closed with (a loss of the activity not
   * integrated). A closed period is never counted again by a later rule.
   */
  earlierRules?: boolean;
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
  /** The family questionnaire and the owner's variant of the year; absent — individual only, as before F2. */
  filing?: { family: FamilyStatus | null; selected: FilingKind | null };
  /** The day the activity began (the tax planning profile): when the 20 % reduction of art. 32.3 may apply. */
  activityStart?: string | null;
};

/** Art. 58 LIRPF (BOE-A-2006-20764, checked 2026-12-06): 2 400, 2 700, 4 000, 4 500 € by order; +2 800 € under three. */
const childAmounts = [240_000n, 270_000n, 400_000n, 450_000n];
const underThree = 280_000n;
/** Art. 32.3 LIRPF: 20 % of the positive net income, on at most 100 000 € a year. */
const startCapMinor = 10_000_000n;

/** The minimum for the children of the questionnaire under 25 at 31 December of the year (older first), cents. */
export function childrenMinimum(year: number, family: FamilyStatus | null | undefined) {
  const own = (family?.children ?? []).filter(row => row.birthYear <= year && year - row.birthYear < 25).sort((a, b) => a.birthYear - b.birthYear);
  return own.reduce((sum, row, index) => sum + childAmounts[Math.min(index, 3)] + (year - row.birthYear < 3 ? underThree : 0n), 0n);
}

/** Other expenses of work income (art. 19.2.f LIRPF), for the Russian reference line. */
const workExpensesMinor = 200_000n;

const roundDiv = (value: bigint, by: bigint) => (value * 2n + by) / (by * 2n);
/**
 * Art. 20 LIRPF (current wording): the reduction of a net work income below 19 747,5 € — 7 302 € up to 14 852 €, then
 * 7 302 − 1,75 × (net − 14 852) up to 17 673,52 €, then 2 364,34 − 1,14 × (net − 17 673,52); none when the income other
 * than work (not exempt) exceeds 6 500 €; the balance never negative. Cents; halves rounded up.
 */
export function workReduction(netMinor: bigint, otherIncomeMinor: bigint): bigint {
  if (netMinor <= 0n || otherIncomeMinor > 650_000n || netMinor >= 1_974_750n) return 0n;
  const reduction = netMinor <= 1_485_200n ? 730_200n
    : netMinor <= 1_767_352n ? 730_200n - roundDiv((netMinor - 1_485_200n) * 175n, 100n)
    : 236_434n - roundDiv((netMinor - 1_767_352n) * 114n, 100n);
  const own = reduction > 0n ? reduction : 0n;
  return own < netMinor ? own : netMinor;
}

export const annualAssumptions = [
  "Испанская часть: доход деятельности — оплаты счетов клиентам в EUR; вычеты — модель вычетов IRPF и амортизация (срез B).",
  "Gastos de difícil justificación 2026: 10 % чистого дохода, не больше 3 000 € (DA 67 LIRPF; AEAT связывает 10 % для 2026 и с RDL 22/2026; RDL 43/2026 ждёт convalidación в Конгрессе) — ждёт бухгалтера, перепроверить после convalidación.",
  "Reducciones ст. 32.2 LIRPF не применяются; ст. 32.3 (20 % при начале деятельности) и минимум по детям (ст. 58) — только по слову владельца в «Решениях года»; mínimo personal 5 550 € (ст. 57 LIRPF), при общей подаче — один на семью (ст. 84.2.2.º); убыток деятельности при общей подаче интегрируется в общую базу (ст. 48).",
  "Общая подача (tributación conjunta): база уменьшается на 3 400 € — сначала общая, без отрицательной, остаток — база сбережений (ст. 84.2.3.º LIRPF); доход супруги — по анкете; база сбережений в оценке 0.",
  "Шкалы 2026: государственная (ст. 63 LIRPF) и Cataluña (ст. 611-1 libro sexto Codi tributari, Decret-llei 5/2025).",
  "Авансы — поданные 130 года из архива AEAT (сумма платежей); неподанные кварталы не вычитаются.",
  "Удержания — поле владельца (по умолчанию 0: клиенты не удерживают IRPF).",
  russiaIncomeDecision,
];

const zeroScale = (label: string) => ({ label, scaleMinor: "0", minimumScaleMinor: "0", cuotaMinor: "0" });

type Scales = NonNullable<ReturnType<typeof scalesFor>>;
const cuotaFor = (scales: Scales, base: bigint) =>
  cuotaIntegra(scales.state, base, scales.minimumMinor) + cuotaIntegra(scales.catalonia, base, scales.minimumMinor);

export function annualEstimate(input: AnnualInput): Omit<AnnualView, "source" | "sourceReason"> {
  const { year, residence, settings } = input;
  const income = BigInt(input.incomeMinor);
  const expenses = BigInt(input.expensesMinor);
  const previous = income - expenses;
  const allowance = input.method === "simplified" ? simplifiedAllowance(previous, year, 4) : 0n;
  const beforeStart = previous - allowance;
  // Art. 32.3: the owner's word only; computed for the warning when not set.
  const startCut = beforeStart > 0n ? ratio(beforeStart < startCapMinor ? beforeStart : startCapMinor, 20n, 100n) : 0n;
  const startYears = input.activityStart ? [Number(input.activityStart.slice(0, 4)), Number(input.activityStart.slice(0, 4)) + 1] : [];
  const start = settings.startReduction === "yes" ? startCut : 0n;
  const net = beforeStart - start;
  const base = net > 0n ? net : 0n;
  const withholding = BigInt(settings.withholdingMinor);
  const option = input.filing ? filingFor(year, input.filing.family, input.filing.selected)
    : { available: false, selected: "individual" as const, reason: "Общая подача не рассматривается." };
  const spouse = option.available && input.filing?.family ? BigInt(input.filing.family.spouseIncomeMinor) : 0n;
  // Art. 48 and 84.1: the members' income is integrated within the general base without limit — a loss of the activity too.
  const integrated = input.earlierRules ? base + spouse : net + spouse;
  const reduction = option.available ? jointReduction(integrated > 0n ? integrated : 0n, 0n) : null;
  const jointBase = reduction ? reduction.generalMinor : null;
  const selectedBase = option.selected === "joint" && jointBase !== null ? jointBase : base;

  const advances = input.quarters.map(row => ({
    quarter: row.quarter, filedMinor: row.filedMinor, estimateMinor: row.estimateMinor,
    note: row.filedMinor !== null
      ? row.unpaidMinor && row.unpaidMinor !== "0"
        ? `Подан ${euro(row.filedMinor)}, по архиву AEAT не оплачено ${euro(row.unpaidMinor)} — если оплачено банком, внесите платёж в архив; можно ли вычесть неоплаченный аванс в 100, сверьте с бухгалтером.`
        : null
      : row.state === "before_start" ? "До начала деятельности."
      // Filed, its sum unknown: the advance is not deducted until the payment or the result is entered (review 2, item 4).
      : row.declared && row.estimateMinor !== null && row.estimateMinor !== "0"
        ? `Декларация 130 в архиве AEAT, сумма подачи не внесена: оценка ${euro(row.estimateMinor)} — не вычтена; внесите платёж или результат подачи.`
      // A zero estimate of a declared quarter (K3 tails): the declaration named too — nothing to deduct.
      : row.declared && row.estimateMinor === "0"
        ? "Декларация 130 в архиве AEAT, сумма подачи не внесена: оценка 0,00 € — вычитать нечего; внесите платёж или результат подачи."
      : row.estimateMinor !== null && row.estimateMinor !== "0" ? `Ещё не подан: оценка ${euro(row.estimateMinor)} — не вычтена.`
      : "Ещё не подан.",
  }));
  const advancesTotal = advances.reduce((sum, row) => sum + BigInt(row.filedMinor ?? "0"), 0n);
  const scales = scalesFor(year);
  // Art. 58 and 61.1.ª: the children's minimum, when the owner confirmed the conditions; in an individual return split with
  // a resident spouse who has the same right, in the joint one in full (art. 84.2).
  const children = childrenMinimum(year, input.filing?.family);
  const counted = settings.childrenMinimum === "yes" ? children : 0n;
  const sharing = Boolean(input.filing?.family && input.filing.family.marriedOn !== null && input.filing.family.marriedOn <= `${year}-12-31`
    && input.filing.family.spouseResident);
  const minimumOf = (kind: FilingKind) => (scales?.minimumMinor ?? 0n) + (kind === "joint" || !sharing ? counted : counted / 2n);
  const variant = (variantBase: bigint, kind: FilingKind) => {
    const own = minimumOf(kind);
    const cuota = scales ? cuotaIntegra(scales.state, variantBase, own) + cuotaIntegra(scales.catalonia, variantBase, own) : null;
    return { baseMinor: variantBase.toString(), minimumMinor: own.toString(), cuotaMinor: cuota === null ? null : cuota.toString(),
      resultMinor: cuota === null ? null : (cuota - advancesTotal - withholding).toString() };
  };
  const individual = variant(base, "individual");
  const jointView = reduction && jointBase !== null ? { ...variant(jointBase, "joint"), reductionMinor: ((integrated > 0n ? integrated : 0n) - jointBase).toString(),
    unusedMinor: reduction.unusedMinor.toString(), spouseIncomeMinor: spouse.toString() } : null;
  const chosen = input.filing?.selected != null && input.filing.selected === option.selected;
  const filing = { available: option.available, selected: option.selected, chosen, reason: option.reason, individual, joint: jointView,
    differenceMinor: jointView?.resultMinor != null && individual.resultMinor !== null
      ? (BigInt(jointView.resultMinor) - BigInt(individual.resultMinor)).toString() : null,
    children: input.filing?.family?.children.length ?? 0 };
  const minimum = minimumOf(option.selected === "joint" && jointView ? "joint" : "individual");
  const residenceView = { country: residence.country, source: residence.source, includeForeign: residence.includeForeign, stored: residence.stored };
  const common = {
    year, review: "needs_review" as const, residence: residenceView,
    incomeMinor: income.toString(), expensesMinor: expenses.toString(), netPreviousMinor: previous.toString(),
    allowanceMinor: allowance.toString(), netMinor: net.toString(), baseMinor: selectedBase.toString(), minimumMinor: minimum.toString(),
    advancesMinor: advancesTotal.toString(), withholdingMinor: withholding.toString(), advances, assumptions: annualAssumptions, filing,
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
      notes: [`Шкалы IRPF ${year} года не заведены: годовая оценка не считается — ждёт бухгалтера.`] };
  }
  const scaleOf = (label: string, scale: Scale) => ({ label, scaleMinor: cuotaOf(scale, selectedBase).toString(),
    minimumScaleMinor: cuotaOf(scale, minimum < selectedBase ? minimum : selectedBase).toString(), cuotaMinor: cuotaIntegra(scale, selectedBase, minimum).toString() });
  const state = scaleOf("Estatal", scales.state);
  const region = scaleOf("Cataluña", scales.catalonia);
  const cuota = BigInt(state.cuotaMinor) + BigInt(region.cuotaMinor);
  const result = cuota - advancesTotal - withholding;
  const notDeducted = (row: (typeof advances)[number]) => row.filedMinor === null && row.estimateMinor !== null && row.estimateMinor !== "0";
  const declared = new Set(input.quarters.filter(row => row.declared).map(row => row.quarter));
  const pending = advances.filter(row => notDeducted(row) && !declared.has(row.quarter));
  const unsummed = advances.filter(row => notDeducted(row) && declared.has(row.quarter));
  if (pending.length) notes.push(`Не поданы 130 за ${pending.map(row => romanQuarter[row.quarter - 1]).join(", ")} квартал: их авансы не вычтены.`);
  if (unsummed.length) notes.push(`130 за ${unsummed.map(row => romanQuarter[row.quarter - 1]).join(", ")} квартал в архиве AEAT без суммы подачи: ${unsummed.length > 1 ? "авансы не вычтены" : "аванс не вычтен"}.`);
  if (!residence.stored) notes.push(residence.source);
  const quarterly = settings.withholdingQuartersMinor?.reduce((sum, minor) => sum + BigInt(minor), 0n);
  if (quarterly !== undefined && quarterly !== withholding) {
    notes.push(`Удержания по кварталам (графа 06 модели 130) — ${euro(quarterly.toString())}, удержания года — ${euro(withholding.toString())}: модель 100 считает удержания года; сверьте в «Решениях года».`);
  }
  if (option.selected === "joint") notes.push("Общая подача: оценка, ждёт бухгалтера.");
  if (children > 0n && settings.childrenMinimum === undefined) {
    notes.push(`Минимум по детям (ст. 58 LIRPF) не применяется: условия не подтверждены. При выполнении — ${euro(children.toString())} (до 25 лет на 31.12, живут с вами, доход ребёнка до 8 000 €, своя декларация не больше 1 800 €; при индивидуальной подаче — пополам с супругом). Отметьте в «IRPF» → «Решения года» — ждёт бухгалтера.`);
  }
  if (settings.childrenMinimum === "yes" && (input.filing?.family?.children ?? []).some(row => year - row.birthYear >= 25)) {
    notes.push("Дети старше 25 лет в минимум не входят — только при инвалидности (ст. 58.1), это решение бухгалтера.");
  }
  if (settings.startReduction === undefined && startCut > 0n && startYears.includes(year)) {
    notes.push(`Уменьшение 20 % при начале деятельности (ст. 32.3 LIRPF) не применяется: условия не подтверждены. При выполнении база меньше на ${euro(startCut.toString())} (первый год с положительным доходом и следующий; в прошлом году деятельности не было; не больше половины выручки от прежнего работодателя). Отметьте в «IRPF» → «Решения года» — ждёт бухгалтера.`);
  }
  if (option.selected === "joint" && jointView && jointView.unusedMinor !== "0") notes.push("Уменьшение 3 400 € больше общей базы: остаток не использован (база сбережений в оценке 0).");
  notes.push(...input.issues ?? []);

  const lines = [
    { key: "income", label: "Ingresos de la actividad", minor: income.toString(), note: null },
    { key: "expenses", label: "Gastos deducibles y amortizaciones", minor: expenses.toString(), note: null },
    { key: "previous", label: "Rendimiento neto previo", minor: previous.toString(), note: null },
    { key: "allowance", label: "Provisiones y gastos de difícil justificación", minor: allowance.toString(),
      note: input.method === "simplified" ? "10 %, не больше 3 000 € (DA 67 LIRPF)" : "Только estimación directa simplificada." },
    ...start ? [{ key: "start", label: "Reducción por inicio de actividad", minor: start.toString(), note: "20 %, ст. 32.3 LIRPF — по слову владельца, ждёт бухгалтера." }] : [],
    { key: "net", label: "Rendimiento neto", minor: net.toString(), note: null },
    ...option.selected === "joint" && jointView ? [
      ...spouse ? [{ key: "spouse", label: "Rendimientos del cónyuge", minor: spouse.toString(), note: "По анкете семьи." }] : [],
      { key: "joint", label: "Reducción por tributación conjunta", minor: jointView.reductionMinor, note: "Ст. 84.2.3.º LIRPF: 3 400 € — ждёт бухгалтера." },
    ] : [],
    { key: "base", label: "Base liquidable general", minor: selectedBase.toString(), note: null },
    { key: "minimum", label: "Mínimo personal y familiar", minor: minimum.toString(),
      note: [option.selected === "joint" ? "Один mínimo del contribuyente на семью (ст. 84.2.2.º LIRPF)." : "Mínimo del contribuyente 5 550 €.",
        counted ? `По детям (ст. 58) ${euro((minimum - (scales?.minimumMinor ?? 0n)).toString())}.` : null,
        "Отдельные минимумы Cataluña не применяются — ждёт бухгалтера."].filter(Boolean).join(" ") },
    { key: "state", label: "Cuota íntegra estatal", minor: state.cuotaMinor, note: null },
    { key: "region", label: "Cuota íntegra autonómica (Cataluña)", minor: region.cuotaMinor, note: null },
    { key: "cuota", label: "Cuota líquida", minor: cuota.toString(), note: "Без вычетов (deducciones) — ждёт бухгалтера." },
    { key: "advances", label: "Pagos fraccionados (modelo 130)", minor: advancesTotal.toString(), note: "Поданные в архиве AEAT." },
    { key: "withholding", label: "Retenciones", minor: withholding.toString(), note: null },
    { key: "result", label: result < 0n ? "Resultado: a devolver" : "Resultado: a ingresar", minor: result.toString(), note: null },
  ];

  // ЭКОС: from the payslips (euros by the Bank of Russia's rate), else the owner's figures. Shown whenever known; it
  // changes the year's result only when «Учитывать в расчётах» is on.
  const figures = input.foreignWork ?? (settings.foreign ? { ...settings.foreign, complete: true } : null);
  let foreign: AnnualView["foreign"] = { state: residence.includeForeign ? "missing" : "off" };
  let main = result;
  // The general base before it is cut to 0 (art. 48: the activity, the spouse's income in a joint return, the work income).
  const joint = option.selected === "joint" && jointBase !== null;
  let beforeCut = joint ? integrated : net;
  {
    if (figures) {
      const gross = BigInt(figures.incomeMinor);
      // Art. 20 LIRPF (tax audit of 10.12.2026, item 2; review A, finding 1): the scale reads the work income less the
      // expenses a)–e) of art. 19.2 only (none for this salary in Ledger); the 2 000 € of 19.2.f are deducted apart; the
      // activity's positive income is the «other income»; the balance is never negative.
      const left = gross - workExpensesMinor - workReduction(gross, net > 0n ? net : 0n);
      const workNet = left > 0n ? left : 0n;
      // Art. 48 LIRPF (item 1): an individual return integrates the activity's loss with the work income, without limit;
      // a joint one keeps its own base, a year counted by earlier rules keeps them.
      const general = option.selected === "joint" && jointBase !== null ? jointBase : input.earlierRules ? base : net;
      const sum = general + workNet;
      beforeCut = (joint ? integrated : net) + workNet;
      const baseWith = sum > 0n ? sum : 0n;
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
            note: variant === "art80" ? "Вариант владельца: с зачётом по ст. 80 LIRPF." : "Вариант владельца: без зачёта." });
        lines[lines.length - 1] = { key: "result", label: main < 0n ? "Resultado: a devolver" : "Resultado: a ingresar", minor: main.toString(),
          note: "С учётом дохода из России." };
        if (!figures.complete) notes.push("Доход из России учтён не полностью (нет листков или курса) — итог неполный.");
      }
    }
  }
  // Art. 50.3 LIRPF: a negative general base may be set off against the next four years' positive ones; Ledger keeps no
  // such carry-forward, and says so (old tails of the tax audit, item 6). A year counted by earlier rules keeps its notes.
  if (beforeCut < 0n && !input.earlierRules) notes.push(`Отрицательная база ${input.year}: ${euro(beforeCut.toString())}. По ст. 50.3 LIRPF её можно зачесть`
    + " в положительные базы следующих четырёх лет; Ledger этот перенос не ведёт и в следующих годах не вычитает — укажите его в декларации и сверьте с бухгалтером.");
  // On for this year (with figures or not): never turned off silently — the owner decides (decision of 06.12.2026).
  if (residence.includeForeign) notes.push(russiaIncludedWarning(input.year));
  return { ...common, status: "estimated", state, region, cuotaMinor: cuota.toString(), resultMinor: main.toString(), lines, foreign, notes };
}
