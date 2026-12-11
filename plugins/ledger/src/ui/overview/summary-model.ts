// The summary on top of «Обзор»: what the four figures, the accounts' rows and the goal's line say. One region at a
// time, every sum in its own currency; «нет данных» is never shown as zero.
import type { CashflowTarget, Envelope, RegionCash } from "../../core/cashflow/contract.ts";
import type { ForecastCardView } from "../../core/forecast/contract.ts";
import { balanceOrigin, balanceStatus } from "../cashflow/model.ts";
import { amount } from "../kit/money.ts";

const noData = "нет данных";

export interface SummaryFigure {
  id: "free" | "accounts" | "expected" | "reserves";
  label: string;
  value: string;
  note: string;
  tone: "success" | "error" | "neutral";
  /** The section the figure comes from. */
  target: CashflowTarget | null;
  /** What the money on the accounts consists of; only on the first figure, and only when every part is known. */
  parts: readonly { id: "free" | "reserves" | "other"; share: number }[];
}

/** What is set aside out of the money on the accounts: the envelopes «Свободно» subtracts. */
const reserveIds: readonly Envelope["id"][] = ["taxes", "social", "subscriptions"];
/** A share to four places, rounded half up. */
const share = (part: bigint, whole: bigint) => Number((part * 10000n + whole / 2n) / whole) / 10000;

function plain(id: SummaryFigure["id"], label: string, envelope: Envelope | undefined): SummaryFigure {
  return { id, label, value: envelope?.minor == null ? noData : amount(envelope.minor, envelope.currency),
    note: envelope?.note ?? "Нет данных о счетах.", tone: "neutral", target: envelope?.target ?? null, parts: [] };
}

/** The cashflow sends the envelope only while a client owes: without it nothing is owed. Invoices belong to Spain. */
function expected(region: RegionCash, envelope: Envelope | undefined): SummaryFigure {
  const label = "Ожидается по счетам";
  if (region.region !== "ES") return { id: "expected", label, value: "—", note: "Счета клиентов учитываются в Испании.", tone: "neutral", target: null, parts: [] };
  if (!envelope) return { id: "expected", label, value: amount("0", region.currency), note: "Неоплаченных счетов нет.", tone: "neutral", target: "invoices", parts: [] };
  return { ...plain("expected", label, envelope), target: "invoices" };
}

/**
 * What «Свободно» does not subtract: the cashflow counts a reserve without data as nothing, so the free sum is then too
 * large. `null` — every reserve is known, or the free sum itself is not. Said wherever the sum is shown (review of W2a).
 */
export function notSubtracted(region: RegionCash): string | null {
  const find = (id: Envelope["id"]) => region.envelopes.find(row => row.id === id);
  const missing = reserveIds.flatMap(id => find(id) ?? []).filter(row => row.minor === null);
  return find("free")?.minor != null && missing.length ? `Не вычтено (${noData}): ${missing.map(row => row.title).join(", ")}` : null;
}

/** «Свободно сейчас», «На счетах», «Ожидается по счетам», «Резервы и обязательства» of one region. */
export function summaryFigures(region: RegionCash): SummaryFigure[] {
  const find = (id: Envelope["id"]) => region.envelopes.find(row => row.id === id);
  const accounts = find("accounts");
  const free = find("free");
  const promised = reserveIds.flatMap(id => find(id) ?? []);
  const missing = promised.filter(row => row.minor === null);
  const reserved = promised.length && !missing.length ? promised.reduce((sum, row) => sum + BigInt(row.minor!), 0n) : null;

  const freeMinor = free?.minor == null ? null : BigInt(free.minor);
  const onAccounts = accounts?.minor == null ? null : BigInt(accounts.minor);
  const parts: SummaryFigure["parts"][number][] = [];
  if (freeMinor !== null && freeMinor >= 0n && reserved !== null && onAccounts !== null && onAccounts > 0n) {
    parts.push({ id: "free", share: share(freeMinor, onAccounts) }, { id: "reserves", share: share(reserved, onAccounts) });
    const other = onAccounts - freeMinor - reserved;
    // A remainder that rounds to no share (a cent of «Все»'s conversions) is not shown as a part.
    if (other > 0n && share(other, onAccounts) > 0) parts.push({ id: "other", share: share(other, onAccounts) });
  }

  return [
    // The cashflow counts a reserve without data as nothing, so the free sum is then too large: it says what it lacks
    // and is not shown as a success.
    { ...plain("free", "Свободно сейчас", free), parts,
      ...notSubtracted(region) ? { note: notSubtracted(region)! } : {},
      tone: freeMinor === null || freeMinor === 0n ? "neutral" : freeMinor < 0n ? "error" : missing.length ? "neutral" : "success" },
    plain("accounts", "На счетах", accounts),
    expected(region, find("receivable")),
    { id: "reserves", label: "Резервы и обязательства", tone: "neutral", parts: [],
      value: reserved === null ? noData : amount(reserved.toString(), region.currency),
      note: missing.length ? `${noData}: ${missing.map(row => row.title).join(", ")}`
        : promised.length ? promised.map(row => row.title).join(" · ") : "Нет данных о счетах.",
      target: promised.find(row => row.target)?.target ?? null },
  ];
}

export interface AccountRow { id: string; title: string; note: string; value: string; debt: boolean }

/** The accounts of a region: the balance and the day it is known on. */
export function accountRows(region: RegionCash): AccountRow[] {
  return region.lines.map(line => ({
    // The day and, as on «Банковские счета», where the balance comes from (the owner's word of 11.12.2026).
    id: `${line.account}/${line.currency}`, title: line.title, note: [balanceStatus(line), balanceOrigin(line)].filter(Boolean).join(" · "),
    value: line.minor === null ? noData : amount(line.minor, line.currency), debt: line.debt,
  }));
}

export interface GoalLine { title: string; percent: number | null; text: string }

/** The savings goal of a region: how much of it is saved; without a target only the saved sum. */
export function goalLine(goal: ForecastCardView["ES"]["goal"], currency: string): GoalLine | null {
  if (!goal) return null;
  if (goal.savedMinor === null) return { title: goal.title, percent: null, text: noData };
  const saved = amount(goal.savedMinor, currency);
  if (goal.targetMinor === null || goal.targetMinor === "0") return { title: goal.title, percent: null, text: saved };
  const percent = Number(BigInt(goal.savedMinor) * 100n / BigInt(goal.targetMinor));
  return { title: goal.title, percent: Math.min(100, percent), text: `${saved} из ${amount(goal.targetMinor, currency)}` };
}
