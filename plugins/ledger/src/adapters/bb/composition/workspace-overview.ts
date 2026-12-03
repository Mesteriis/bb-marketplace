import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import { generalExpenseProject } from "../../../core/expenses/contracts.ts";
import type { Settlement } from "../../../core/registry/model.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import type { monthCheck } from "../../../core/workspace/activity.ts";
import { closeStepOf, expenseTotals, generalShare, overviewMonths, type OverviewSummary } from "../../../core/workspace/overview.ts";
import type { LedgerScope } from "../access/index.ts";
import type { ImportDatabase } from "../import.ts";

export interface OverviewDeps {
  db: ImportDatabase;
  timeZone: string;
  permitted(scope: LedgerScope): boolean;
  /** The contract's settlement, or null when the contract is unknown or belongs to another client. */
  settlement(clientId: string, contractId: string): Settlement | null;
  /** Confirmed bank operations of the contract's account by month (positive: received). */
  received(binding: Settlement): ReadonlyMap<string, bigint>;
  unmatched(account: string, binding: Settlement): readonly { date: string; minor: string; currency: string }[];
  monthChecks(month: string, contractId: string, binding: Settlement): z.output<typeof monthCheck>[];
  unsettledMeetings?(month: string, contractId: string): { blocking: number; unassigned: number };
}

/** Builds the owner's overview of a contract's month. It only reads: no data or calculation changes here. */
export function overviewOf(deps: OverviewDeps, input: { clientId: string; contractId: string; month: string }): OverviewSummary {
  const binding = deps.settlement(input.clientId, input.contractId);
  if (!binding) throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Договор не относится к выбранному клиенту." });
  const { db } = deps;
  const months = overviewMonths(input.month);
  const received = deps.received(binding);
  // The client's projects and, when they are its to bear, the business's general expenses (see generalShare).
  const expenseRows = (where: string, ...args: string[]) => db.prepare(`SELECT json_extract(e.details, '$.date') AS date,
      json_extract(e.details, '$.minor') AS minor, json_extract(e.details, '$.currency') AS currency
    FROM ledger_expenses e
    LEFT JOIN ledger_registry_records p ON p.kind='project' AND p.id=e.project_id
    WHERE ${where} AND json_extract(e.details, '$.date') >= ? AND json_extract(e.details, '$.date') < date(? || '-01', '+1 month')`)
    .all(...args, `${months[0]}-01`, input.month)
    .map(row => ({ date: String(row.date), minor: String(row.minor), currency: String(row.currency) }));
  const canExpenses = deps.permitted("expenses");
  const business = String(db.prepare("SELECT json_extract(body, '$.businessId') AS business FROM ledger_registry_records WHERE kind='client' AND id=?")
    .get(input.clientId)?.business ?? "");
  const autonomoClients = db.prepare(`SELECT DISTINCT json_extract(c.body, '$.businessId') AS business, c.id AS client
    FROM ledger_registry_records s JOIN ledger_registry_records c ON c.kind='client' AND c.id=json_extract(s.body, '$.clientId')
    WHERE s.kind='settlement' AND json_extract(s.body, '$.contour')='autonomo'`).all()
    .map(row => ({ business: String(row.business), client: String(row.client) }));
  const share = generalShare({ contour: binding.contour, business, client: input.clientId, autonomo: autonomoClients });
  const own = canExpenses ? expenseRows("json_extract(p.body, '$.clientId')=?", input.clientId) : [];
  const shared = canExpenses && share !== "hidden" ? expenseRows("e.project_id=?", generalExpenseProject) : [];
  const { spent, other } = expenseTotals(share === "included" ? [...own, ...shared] : own, binding.currency, months, input.month);
  const generalMonth = expenseTotals(shared, binding.currency, months, input.month).spent.get(input.month) ?? 0n;

  const previous = months.at(-2) ?? input.month;
  const waiting = new Map<string, { count: number; minor: bigint }>();
  for (const row of deps.unmatched(binding.accountId, binding)) {
    const period = row.date.slice(0, 7);
    if ((period !== input.month && period !== previous) || BigInt(row.minor) <= 0n || row.currency !== binding.currency) continue;
    const total = waiting.get(period) ?? { count: 0, minor: 0n };
    waiting.set(period, { count: total.count + 1, minor: total.minor + BigInt(row.minor) });
  }

  const autonomo = binding.contour === "autonomo";
  const over = input.month < civilDay(new Date(), deps.timeZone).slice(0, 7);
  let close: OverviewSummary["close"] = null;
  let invoicesToIssue: OverviewSummary["invoicesToIssue"] = [];
  if (autonomo && deps.permitted("time")) {
    const versions = db.prepare(`SELECT v.month, MAX(v.version) AS version,
        (SELECT COUNT(*) FROM ledger_billing_documents d WHERE d.contract_id=v.contract_id AND d.month=v.month
          AND json_extract(d.body, '$.kind')='issued') AS issued
      FROM ledger_billing_versions v WHERE v.contract_id=? AND v.month<=? GROUP BY v.month ORDER BY v.month`)
      .all(input.contractId, input.month);
    invoicesToIssue = versions.filter(row => Number(row.issued) === 0)
      .map(row => ({ month: String(row.month), version: Number(row.version) }));
    if (over) {
      const version = versions.find(row => row.month === input.month)?.version;
      const value = version === undefined ? null : Number(version);
      close = { version: value, step: closeStepOf(value, deps.monthChecks(input.month, input.contractId, binding)) };
    }
  }
  const meetings = autonomo && deps.permitted("time") ? deps.unsettledMeetings?.(input.month, input.contractId) : undefined;
  return {
    currency: binding.currency, contour: binding.contour,
    months: months.map(id => ({ id, receivedMinor: (received.get(id) ?? 0n).toString(), spentMinor: (spent.get(id) ?? 0n).toString() })),
    otherExpenses: other,
    bank: [...waiting].sort(([a], [b]) => a.localeCompare(b)).map(([period, total]) => ({ month: period, count: total.count, minor: total.minor.toString() })),
    close,
    meetings: meetings?.blocking ?? null,
    unassignedMeetings: meetings?.unassigned ?? null,
    general: share === "hidden" || !canExpenses ? null : { minor: generalMonth.toString(), included: share === "included" },
    invoicesToIssue,
  };
}
