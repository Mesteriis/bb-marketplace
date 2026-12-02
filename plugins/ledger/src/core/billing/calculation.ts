import { calendarWindow } from "../time/calendar.ts";
import { rate } from "../registry/model.ts";
import type { Rate } from "../registry/model.ts";
import type { CalendarEntry } from "../time/contract.ts";
import { BillingError, contractPolicy, manual, month, official } from "./contracts.ts";
import type { CalendarMonth, Compensation, ContractPolicy, FxSnapshot, RateLookup } from "./contracts.ts";

function exact(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
}

function rounded(numerator: bigint, denominator: bigint) {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

function invalid(message: string): never {
  throw new BillingError("invalid", message);
}

type ProjectWork = {
  rates: Map<string, { rate: Rate; seconds: number }>;
  worklogs: CalendarEntry[];
  minorSeconds: bigint;
};

export function calculateProjectWork(contractId: string, entries: CalendarEntry[],
  { from, through }: Pick<CalendarMonth, "from" | "through">, currency: string, rateOn: RateLookup) {
  const workByProject = new Map<string, ProjectWork>();
  const identities = new Set<string>();
  for (const worklog of entries) {
    if (worklog.target?.contractId !== contractId) continue;
    const { day, target, seconds, remoteId, jira, localId } = worklog;
    if (worklog.state !== "submitted" || worklog.needsReview || !Number.isSafeInteger(seconds) || !seconds
      || seconds < 0 || day < from || day > through || !(remoteId && jira || localId)) {
      invalid("Календарная строка не подтверждена.");
    }
    const identity = JSON.stringify(remoteId && jira ? [jira.instance, remoteId] : [localId]);
    if (identities.has(identity)) invalid("Календарь содержит повторное списание.");
    identities.add(identity);
    const match = rateOn({ contractId, projectId: target.projectId, on: day });
    if (!match) invalid(`Не найдена ставка проекта ${target.projectId} на ${day}.`);
    const applied = rate.parse(match);
    if (applied.currency !== currency) {
      invalid(`Ставка проекта ${target.projectId} задана не в валюте договора.`);
    }
    if (applied.contractId !== contractId || applied.projectId !== target.projectId
      || !applied.startsOn || applied.startsOn > day || (applied.endsBefore && day >= applied.endsBefore)) {
      invalid("Реестр вернул неприменимую ставку проекта.");
    }
    const project: ProjectWork = workByProject.get(target.projectId) ?? { rates: new Map(), worklogs: [], minorSeconds: 0n };
    const previous = project.rates.get(applied.id);
    if (previous && JSON.stringify(previous.rate) !== JSON.stringify(applied)) invalid("Ставка изменилась во время расчёта.");
    project.rates.set(applied.id, { rate: applied, seconds: (previous?.seconds ?? 0) + seconds });
    project.worklogs.push(worklog);
    project.minorSeconds += BigInt(applied.minor) * BigInt(seconds);
    workByProject.set(target.projectId, project);
  }

  const lines = [...workByProject.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([projectId, project]) => ({
    projectId,
    minor: rounded(project.minorSeconds, 3600n).toString(),
    rates: [...project.rates.values()].sort((a, b) => a.rate.id.localeCompare(b.rate.id)),
    worklogs: project.worklogs.sort((a, b) => a.day.localeCompare(b.day) || JSON.stringify(a).localeCompare(JSON.stringify(b))),
  }));
  const servicesMinor = lines.reduce((sum, line) => sum + BigInt(line.minor), 0n);
  return { lines, servicesMinor };
}

export function calculateItqWork(contractId: string, entries: CalendarEntry[],
  window: Pick<CalendarMonth, "from" | "through">, rateOn: RateLookup) {
  const { lines, servicesMinor } = calculateProjectWork(contractId, entries, window, "RUB", rateOn);
  return {
    lines: lines.map(({ projectId, minor, rates, worklogs }) => ({ projectId, rubMinor: minor, rates, worklogs })),
    servicesRubMinor: servicesMinor,
  };
}

function requireCalendar(contractId: string, period: string, calendar: CalendarMonth) {
  const window = calendarWindow("month", `${period}-01`);
  const ready = calendar.jiraComplete === undefined ? calendar.readyToClose : calendar.jiraComplete &&
    calendar.entries.every(row => !row.needsReview || (row.target ? row.target.contractId !== contractId
      : !!row.assignmentTargets?.length && row.assignmentTargets.every(target => target.contractId !== contractId)));
  if (!ready || calendar.from !== window.from || calendar.through !== window.through) {
    throw new BillingError("conflict", "Календарь месяца не готов к закрытию.");
  }
  return window;
}

function orderCompensations(compensations: Compensation[]) {
  return [...compensations].sort((a, b) => a.projectId.localeCompare(b.projectId) || a.expenseId.localeCompare(b.expenseId));
}

export function assertDirectCompensationsAllowed(currency: string, compensationCount: number) {
  if (currency !== "EUR" && compensationCount > 0) {
    invalid("Компенсации доступны только для договора в EUR.");
  }
}

export function calculateDirect(input: {
  month: string;
  contractId: string;
  versionId: string;
  currency: string;
  calendar: CalendarMonth;
  compensations: Compensation[];
}, rateOn: RateLookup) {
  const period = month.parse(input.month);
  const { contractId, versionId, currency } = input;
  const window = requireCalendar(contractId, period, input.calendar);
  assertDirectCompensationsAllowed(currency, input.compensations.length);
  const { lines, servicesMinor } = calculateProjectWork(contractId, input.calendar.entries, window, currency, rateOn);
  const compensations = orderCompensations(input.compensations);
  const compensationMinor = compensations.reduce((sum, line) => sum + BigInt(line.eurMinor), 0n);
  const totalMinor = servicesMinor + compensationMinor;
  if (!totalMinor) invalid("Нет суммы для выставления счёта.");
  return {
    kind: "calculated_direct" as const, month: period, contractId, versionId, currency, lines, compensations,
    servicesMinor: servicesMinor.toString(), compensationMinor: compensationMinor.toString(), totalMinor: totalMinor.toString(),
  };
}

export function calculateItq(input: {
  month: string;
  contract: ContractPolicy;
  calendar: CalendarMonth;
  fx: FxSnapshot;
  compensations: Compensation[];
}, rateOn: RateLookup) {
  const period = month.parse(input.month);
  const contract = contractPolicy.parse(input.contract);
  const { from, through } = requireCalendar(contract.contractId, period, input.calendar);
  if (input.fx.status === "manual_confirmation_required") {
    throw new BillingError("conflict", "Для курса требуется отдельное ручное подтверждение.");
  }
  const fx = input.fx.status === "official" ? official.parse(input.fx) : manual.parse(input.fx);
  if (fx.date < from || fx.date > through) invalid("Дата курса за пределами расчётного месяца.");
  if (fx.rates.RUB.nominal !== 1 || fx.rates.RUB.value !== "1") invalid("Неверная базовая котировка RUB.");
  const quote = exact(fx.rates.EUR.value);
  const surcharge = exact(contract.eurSurcharge);
  const officialDenominator = quote.denominator * BigInt(fx.rates.EUR.nominal);
  const effective = {
    numerator: (quote.numerator * surcharge.denominator + surcharge.numerator * officialDenominator).toString(),
    denominator: (officialDenominator * surcharge.denominator).toString(),
  };

  const { lines, servicesRubMinor } = calculateItqWork(contract.contractId, input.calendar.entries, { from, through }, rateOn);
  const servicesEurMinor = rounded(servicesRubMinor * BigInt(effective.denominator), BigInt(effective.numerator));
  const compensations = orderCompensations(input.compensations);
  const compensationEurMinor = compensations.reduce((sum, line) => sum + BigInt(line.eurMinor), 0n);
  if (!servicesEurMinor && !compensationEurMinor) invalid("Нет суммы для выставления счёта.");
  return {
    kind: "calculated" as const, month: period, contract, fx, effectiveEurRate: effective, lines, compensations,
    servicesRubMinor: servicesRubMinor.toString(), servicesEurMinor: servicesEurMinor.toString(),
    compensationEurMinor: compensationEurMinor.toString(), totalEurMinor: (servicesEurMinor + compensationEurMinor).toString(),
  };
}

export type Calculation = ReturnType<typeof calculateItq> | ReturnType<typeof calculateDirect>;

export const ledgerIssuanceChannel = "Makosh Ledger";

export function issuanceChannel(value: Calculation) {
  return value.kind === "calculated" ? value.contract.issuanceChannel : ledgerIssuanceChannel;
}

export function calculationTotal(value: Calculation) {
  return value.kind === "calculated"
    ? { currency: "EUR", minor: value.totalEurMinor }
    : { currency: value.currency, minor: value.totalMinor };
}
