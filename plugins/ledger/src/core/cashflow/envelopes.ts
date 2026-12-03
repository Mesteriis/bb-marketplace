// The envelopes of each region in its own currency: what the money on the accounts is already promised to, and what
// is left. Spain: taxes, social security, subscriptions, reimbursable, free. Russia: subscriptions, credit card, free.
import type { Region } from "../personal/summary.ts";
import { addDays, addMonths } from "../subscriptions/dates.ts";
import type { ExpectedPayment } from "../subscriptions/forecast.ts";
import type { CashAccount, RegionLines } from "./balances.ts";
import { isOpen, mainCurrency } from "./balances.ts";
import type { Envelope, TaxTarget } from "./contract.ts";
import type { CashOperation, SubscriptionFact } from "./tax.ts";

export type Compensation = { clientId: string; client: string; currency: string; minor: string };
const dayText = (date: string) => date.split("-").reverse().join(".");
const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);
const box = (fields: Omit<Envelope, "lines" | "target" | "review" | "incoming"> & Partial<Envelope>): Envelope =>
  ({ lines: [], target: null, review: null, incoming: false, ...fields });

/** «На счетах» in the region's own currency; `null` when no account of that currency has a balance. */
export function accountsEnvelope(region: Region, money: RegionLines): Envelope {
  const currency = mainCurrency[region];
  const total = money.totals.find(row => row.currency === currency);
  const known = money.lines.some(line => line.currency === currency && line.minor !== null);
  const others = money.totals.filter(row => row.currency !== currency).map(row => row.currency);
  const notes = [
    !money.lines.length ? "Нет счетов: добавьте счёт и загрузите выписку."
      : !known ? "Нет данных: загрузите выписку." : total?.partial ? "Не по всем счетам есть выписка." : "",
    money.lines.some(line => line.stale) ? "Есть устаревшие остатки — даты у счетов." : "",
    others.length ? `${others.join(", ")} — отдельно, не пересчитано.` : "",
    region === "RU" && money.lines.some(line => line.debt) ? "Долг по кредитке — со знаком минус." : "",
  ].filter(Boolean);
  return box({ id: "accounts", title: "На счетах", currency, minor: known && total ? total.minor : null,
    note: notes.join(" ") || "По последним выпискам.", target: "accounts" });
}

/** Subscriptions expected in 30 days of one region and currency; «под вопросом» apart; RETA goes to «Соцстрах». */
export function subscriptionsEnvelope(region: Region, upcoming: readonly ExpectedPayment[], facts: ReadonlyMap<string, SubscriptionFact>): Envelope {
  const currency = mainCurrency[region];
  const own = upcoming.filter(row => row.region === region && facts.get(row.subscriptionId)?.category !== "social-security");
  const main = own.filter(row => row.currency === currency);
  const firm = main.filter(row => row.state !== "maybe_cancelled");
  const total = (rows: readonly ExpectedPayment[]) => sum(rows.map(row => BigInt(row.minor)));
  const personal = total(firm.filter(row => row.sphere === "personal"));
  const business = total(firm.filter(row => row.sphere === "business"));
  const reimbursed = total(firm.filter(row => row.reimbursedBy));
  const doubtful = total(main.filter(row => row.state === "maybe_cancelled"));
  const lines = [
    { label: "Личные", minor: personal.toString() },
    ...region === "ES" ? [{ label: "Autónomo", minor: business.toString() }] : business ? [{ label: "Деловые", minor: business.toString() }] : [],
    ...reimbursed ? [{ label: "из них возмещает клиент", minor: reimbursed.toString() }] : [],
    ...doubtful ? [{ label: "Под вопросом, не входит", minor: doubtful.toString() }] : [],
  ];
  const foreign = [...new Set(own.filter(row => row.currency !== currency).map(row => row.currency))];
  const note = [firm.length ? `Ожидаемые списания на 30 дней: ${firm.length}.` : "Нет подписок на 30 дней.",
    foreign.length ? `Подписки в ${foreign.join(", ")} — отдельно, не пересчитаны.` : ""].filter(Boolean).join(" ");
  return box({ id: "subscriptions", title: "Подписки", currency, minor: (personal + business).toString(), note, lines, target: "subscriptions" });
}

/** The nearest RETA quota: a «Соцстрах» subscription, else the last such charge within 45 days a month on. */
export function socialEnvelope(today: string, upcoming: readonly ExpectedPayment[], facts: ReadonlyMap<string, SubscriptionFact>,
  operations: readonly CashOperation[]): Envelope {
  const base = { id: "social" as const, title: "Соцстрах", currency: "EUR" };
  const planned = upcoming.find(row => row.region === "ES" && row.currency === "EUR" && row.state !== "maybe_cancelled"
    && facts.get(row.subscriptionId)?.category === "social-security");
  if (planned) {
    return box({ ...base, minor: planned.minor, note: `Квота RETA ${dayText(planned.date)} · подписка «${planned.title}»`, target: "subscriptions" });
  }
  const since = addDays(today, -45);
  let last: CashOperation | undefined;
  for (const row of operations) {
    if (row.region === "ES" && row.currency === "EUR" && row.category === "social-security" && row.minor.startsWith("-")
      && row.date >= since && row.date <= today && (!last || row.date > last.date)) last = row;
  }
  if (!last) return box({ ...base, minor: null, note: "Нет данных о квоте RETA", target: "subscriptions" });
  let next = addMonths(last.date, 1);
  while (next < today) next = addMonths(next, 1);
  return box({ ...base, minor: last.minor.slice(1), note: `Квота RETA ${dayText(next)} · как списание ${dayText(last.date)}`, target: "personal" });
}

/** Money clients will return (+): reimbursable subscriptions ahead and expenses marked for compensation, by client. */
export function reimbursableEnvelope(upcoming: readonly ExpectedPayment[], compensations: readonly Compensation[],
  clients: readonly { id: string; name: string }[]): Envelope {
  const names = new Map(clients.map(row => [row.id, row.name]));
  const byClient = new Map<string, { name: string; minor: bigint }>();
  const add = (id: string, name: string, minor: bigint) => {
    const row = byClient.get(id) ?? { name, minor: 0n };
    row.minor += minor;
    byClient.set(id, row);
  };
  for (const row of upcoming) {
    if (row.region === "ES" && row.currency === "EUR" && row.reimbursedBy && row.state !== "maybe_cancelled") {
      add(row.reimbursedBy, names.get(row.reimbursedBy) ?? row.reimbursedBy, BigInt(row.minor));
    }
  }
  for (const row of compensations) if (row.currency === "EUR") add(row.clientId, row.client, BigInt(row.minor));
  const foreign = [...new Set(compensations.filter(row => row.currency !== "EUR").map(row => row.currency))];
  const lines = [...byClient.values()].filter(row => row.minor > 0n).sort((a, b) => a.name.localeCompare(b.name, "ru"))
    .map(row => ({ label: row.name, minor: row.minor.toString() }));
  const note = [lines.length ? "Вернётся от клиентов; к «Свободно» не прибавляется." : "Ничего не ждёт возмещения.",
    foreign.length ? `Компенсации в ${foreign.join(", ")} — на экране расходов.` : ""].filter(Boolean).join(" ");
  return box({ id: "reimbursable", title: "К возмещению", currency: "EUR", minor: sum(lines.map(row => BigInt(row.minor))).toString(),
    note, lines, target: "expenses", incoming: true });
}

/** «Налоги»: the advance 130 still due this year plus IVA 303 of the quarter when its quotas are known. */
export function taxesEnvelope(target: TaxTarget, vat: { minor: string; label: string } | null): Envelope {
  const parts = [target.dueMinor, vat?.minor].filter((value): value is string => value !== null && value !== undefined);
  const deadline = target.quarter ? ` · срок ${dayText(target.quarter.dueOn)}` : "";
  return box({ id: "taxes", title: "Налоги", currency: "EUR", minor: parts.length ? sum(parts.map(BigInt)).toString() : null,
    note: `Оценка, ждёт PBA${deadline}`, review: "needs_review", target: "tax",
    lines: [{ label: "Аванс 130 с начала года", minor: target.dueMinor },
      vat ? { label: vat.label, minor: vat.minor } : { label: "IVA не считается: нет данных", minor: null }] });
}

export function creditEnvelope(money: RegionLines): Envelope {
  const debts = money.lines.filter(line => line.debt && line.currency === "RUB");
  const known = debts.filter(line => line.minor !== null);
  return box({ id: "credit", title: "Кредитка", currency: "RUB",
    minor: known.length ? sum(known.map(line => BigInt(line.minor!))).toString() : null,
    note: !debts.length ? "Кредитных карт нет." : !known.length ? "Нет данных: загрузите выписку карты." : "Уже учтена в «На счетах».",
    target: "accounts" });
}

/** «Свободно» = на счетах − what is promised; what comes back is not added. */
export function freeEnvelope(region: Region, accounts: Envelope, promised: readonly Envelope[]): Envelope {
  const minor = accounts.minor === null ? null
    : (BigInt(accounts.minor) - sum(promised.map(row => row.minor === null ? 0n : BigInt(row.minor)))).toString();
  const formula = region === "ES" ? "На счетах − налоги − соцстрах − подписки; возмещение не прибавляется."
    : "На счетах − подписки; долг по кредитке уже в остатке.";
  return box({ id: "free", title: "Свободно", currency: mainCurrency[region], minor,
    note: minor === null ? "Нет данных об остатках." : formula });
}

/** «Отложить в этом месяце»: what the tax envelope lacks, evenly over the months left to the next deadline. */
export function setAsideFor(today: string, taxes: Envelope, target: TaxTarget, accounts: readonly CashAccount[], money: RegionLines) {
  if (!target.quarter || taxes.minor === null) return null;
  const needed = BigInt(taxes.minor) > 0n ? BigInt(taxes.minor) : 0n;
  const business = new Set(accounts.filter(row => row.purpose === "business" && isOpen(row, today)).map(row => row.id));
  const held = sum(money.lines.filter(line => business.has(line.account) && line.currency === "EUR" && line.minor !== null)
    .map(line => BigInt(line.minor!)));
  const reserved = held <= 0n ? 0n : held < needed ? held : needed;
  const due = target.quarter.dueOn;
  const months = Math.max(1, Number(due.slice(0, 4)) * 12 + Number(due.slice(5, 7)) - (Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7))) + 1);
  const lack = needed - reserved;
  const monthly = (lack + BigInt(months) - 1n) / BigInt(months);
  return { neededMinor: needed.toString(), reservedMinor: reserved.toString(), monthlyMinor: monthly.toString(), months, dueOn: due,
    review: "needs_review" as const };
}
