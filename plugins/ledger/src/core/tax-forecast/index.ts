import { automaticCharge, filingDeadline, periodFor, validDate } from "./calendar.ts";
import { directAdvance } from "./irpf.ts";
import { nonnegative, ratio, readMinor } from "./money.ts";
import { ruleMetadata } from "./sources.ts";
import { cashVatBalance, vatBalance } from "./vat.ts";
import type { Estimate, ForecastRequest, ForecastResult } from "./types.ts";

export type {
  Basis, CashVatEntry, Deadline, DirectIrpf, Estimate, ForecastRequest, ForecastResult, Minor, Period, Source, VatEntry,
} from "./types.ts";

/** Computes one period for an explicitly selected scenario or confirmed regime. */
export function forecastTax(input: ForecastRequest): ForecastResult {
  const issues: string[] = [];
  const result: ForecastResult = {
    basis: { ...input.basis }, applicability: "unknown", period: null, form: null, forms: [],
    deadline: null, rule: ruleMetadata(input.rule), estimate: null, issues,
  };
  if (input.basis?.kind === "unconfirmed") {
    issues.push("unconfirmed-basis");
    return result;
  }
  if (input.basis?.kind !== "confirmed" && input.basis?.kind !== "scenario") {
    issues.push("invalid-basis");
    return result;
  }
  if (input.basis.kind === "scenario" && (typeof input.basis.id !== "string" || !input.basis.id.trim())) {
    issues.push("invalid-scenario-id");
    return result;
  }
  if (!validDate(input.date)) {
    issues.push("invalid-date");
    return result;
  }
  if (input.territory !== "common") {
    result.applicability = input.territory === "unknown" ? "unknown" : "unsupported";
    issues.push(input.territory === "unknown" ? "territory" : "unsupported-territory");
    return result;
  }
  const year = Number(input.date.slice(0, 4));
  const month = Number(input.date.slice(5, 7));
  if (year !== 2026 && year !== 2027) {
    result.applicability = "unsupported";
    issues.push("unsupported-year");
    return result;
  }

  const setForms = (...forms: string[]) => {
    result.form = forms[0] ?? null;
    result.forms = forms;
  };
  const setEstimate = (kind: Estimate["kind"], amount: bigint) => {
    result.applicability = issues.length ? "unknown" : "applicable";
    if (!issues.length) result.estimate = { kind, amountMinor: amount.toString() };
  };
  const unsupported = (issue: string) => {
    result.applicability = "unsupported";
    issues.push(issue);
  };
  const notApplicable = (issue: string) => {
    result.applicability = "not-applicable";
    issues.push(issue);
  };

  switch (input.rule) {
    case "vat-general":
    case "vat-cash": {
      const period = periodFor(year, month, input.cadence);
      result.period = period;
      setForms("303");
      result.deadline = filingDeadline(period, input.cadence);
      setEstimate("vat-balance", input.rule === "vat-general"
        ? vatBalance(input.entries, period, issues)
        : cashVatBalance(input.entries, period, issues));
      break;
    }
    case "vat-annual": {
      if (year < 2027) {
        notApplicable("annual-vat-starts-2027");
        break;
      }
      const turnover = readMinor(input.previousTurnoverMinor, "previousTurnoverMinor", issues);
      if (turnover === null) break;
      if (turnover > 8_500_000n) {
        notApplicable("annual-vat-turnover-limit");
        break;
      }
      const period = periodFor(year, month, "annual");
      if (input.component === "balance") {
        result.period = period;
        result.deadline = filingDeadline(period, "annual", false);
        const advances = readMinor(input.advancesMinor, "advancesMinor", issues);
        const balance = vatBalance(input.entries, period, issues);
        if (advances !== null) setEstimate("vat-balance", balance - advances);
        break;
      }
      if (![4, 7, 10].includes(month)) {
        notApplicable("annual-vat-advance-month");
        break;
      }
      result.period = period;
      result.deadline = automaticCharge(year, month);
      if (!input.reference) {
        issues.push("reference");
        break;
      }
      const reference = input.reference.kind === "start" ? 0n
        : readMinor(input.reference.balanceMinor, "reference.balanceMinor", issues, true);
      if (reference !== null) setEstimate("vat-advance", ratio(nonnegative(reference), 1n, 4n));
      break;
    }
    case "irpf-direct": {
      const period = periodFor(year, month, "quarterly");
      result.period = period;
      const advance = directAdvance(input, year, Math.ceil(month / 3), issues);
      if (advance.status === "exempt") {
        issues.length = 0;
        notApplicable("irpf-advance-exemption");
        break;
      }
      if (advance.status === "unsupported") {
        result.applicability = "unsupported";
        break;
      }
      setForms("130");
      result.deadline = filingDeadline(period, "quarterly");
      if (advance.status === "estimated") setEstimate("irpf-advance", advance.amount);
      break;
    }
    case "vat-group":
      result.period = periodFor(year, month, "monthly");
      setForms("322", ...(input.groupRole === "parent" ? ["353"] : []));
      result.deadline = filingDeadline(result.period, "monthly", input.groupRole === "parent");
      unsupported("unsupported-vat-group-calculation");
      break;
    case "vat-simplified":
    case "irpf-modules":
      result.period = periodFor(year, month, "quarterly");
      setForms(input.rule === "vat-simplified" ? "303" : "131");
      result.deadline = filingDeadline(result.period, "quarterly");
      unsupported("module-assessment-required");
      break;
    case "irpf-aeat":
      if (year < 2027) notApplicable("aeat-irpf-starts-2027");
      else unsupported("aeat-irpf-assessment-required");
      break;
    case "irpf-annual":
      result.period = periodFor(year, month, "annual");
      setForms("100");
      unsupported("annual-irpf-assessment-required");
      break;
  }
  return result;
}
