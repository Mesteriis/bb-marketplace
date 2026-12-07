// The assessment against Ledger's own data, by code: the payment term, the currency, compensations of expenses and the
// IRPF retention. Each difference is shown to the owner as «расходится с Ledger»; nothing is changed by it.
import type { AssessmentBody, Discrepancy } from "./contract.ts";

/** What Ledger holds about the contract (read by the adapter). */
export type LedgerFacts = {
  paymentTermDays: number | null;
  /** The settlement currency and the currencies of the contract's rates. */
  currencies: readonly string[];
  /** Expenses of the contract's client marked «к компенсации» in Ledger (any state but none). */
  compensations: number;
  irpfRetention: "15" | "7" | null;
};

type Term = AssessmentBody["terms"][number];
const textOf = (rows: readonly Term[]) => rows.map(row => `${row.said}\n${row.quote}`).join("\n");

const dayWords = "(?:days?|d[ií]as?|дн(?:ей|я|\\.)?|дней)";
function paymentDays(terms: readonly Term[]) {
  const found = new Set<number>();
  const pattern = new RegExp(`(\\d{1,3})\\s*(?:calendar\\s+|business\\s+|working\\s+|natural(?:es)?\\s+|h[áa]biles\\s+|календарных\\s+|рабочих\\s+)?${dayWords}`, "giu");
  for (const match of textOf(terms.filter(row => row.topic === "payment")).matchAll(pattern)) found.add(Number(match[1]));
  return [...found];
}

const currencySigns: readonly [RegExp, string][] = [
  [/\bEUR\b|€|\beuros?\b|евро/iu, "EUR"], [/\bUSD\b|US\$|\$|\bdollars?\b|d[óo]lares|доллар/iu, "USD"], [/\bGBP\b|£|pounds? sterling/iu, "GBP"],
  [/\bRUB\b|₽|руб/iu, "RUB"], [/\bCHF\b|swiss francs?/iu, "CHF"],
];
function currencies(terms: readonly Term[]) {
  const text = textOf(terms.filter(row => row.topic === "price" || row.topic === "payment"));
  return currencySigns.filter(([pattern]) => pattern.test(text)).map(([, code]) => code);
}

const expensesPattern = /expens|reimburs|gastos|reembols|suplidos|compensaci[oó]n de gastos|расход|возмещ|компенсац/iu;
const retentionPattern = /IRPF|retenci[oó]n|withholding|удержан/iu;
function retention(terms: readonly Term[]) {
  const rows = terms.filter(row => retentionPattern.test(`${row.said} ${row.quote}`));
  const percents = rows.flatMap(row => [...`${row.said} ${row.quote}`.matchAll(/(\d{1,2})(?:[.,]\d+)?\s*%/gu)].map(match => match[1]));
  return { mentioned: rows.length > 0, percents: [...new Set(percents)] };
}

const days = (value: number) => `${value} дн.`;

export function reconcile(assessment: AssessmentBody, facts: LedgerFacts): Discrepancy[] {
  const rows: Discrepancy[] = [];
  const terms = assessment.terms;
  const term = paymentDays(terms);
  if (term.length && (facts.paymentTermDays === null || !term.includes(facts.paymentTermDays))) {
    rows.push({ topic: "payment", contract: term.map(days).join(", "), ledger: facts.paymentTermDays === null ? "не задан" : days(facts.paymentTermDays),
      note: "Срок оплаты в договоре не совпадает со сроком договора в реестре Ledger." });
  } else if (!term.length && facts.paymentTermDays !== null) {
    rows.push({ topic: "payment", contract: "срок не найден в условиях оплаты", ledger: days(facts.paymentTermDays),
      note: "В реестре задан срок оплаты, а в условиях договора его нет." });
  }
  const named = currencies(terms);
  if (facts.currencies.length && (!named.length || named.some(code => !facts.currencies.includes(code)))) {
    rows.push({ topic: "currency", contract: named.length ? named.join(", ") : "валюта не названа", ledger: facts.currencies.join(", "),
      note: named.length ? "Валюта договора отличается от валюты расчётов и ставок в Ledger." : "В договоре не названа валюта, в Ledger она есть." });
  }
  if (facts.compensations > 0 && !expensesPattern.test(textOf(terms))) {
    rows.push({ topic: "compensation", contract: "условия о расходах нет", ledger: `трат «к компенсации» у клиента: ${facts.compensations}`,
      note: "В Ledger есть компенсации расходов этому клиенту, а договор их не предусматривает." });
  }
  const retained = retention(terms);
  if (facts.irpfRetention !== null && (!retained.mentioned || (retained.percents.length && !retained.percents.includes(facts.irpfRetention)))) {
    rows.push({ topic: "irpf", contract: retained.percents.length ? retained.percents.map(value => `${value} %`).join(", ") : "удержание не упомянуто",
      ledger: `${facts.irpfRetention} %`, note: "Удержание IRPF в Ledger не совпадает с условиями договора." });
  } else if (facts.irpfRetention === null && retained.percents.length) {
    rows.push({ topic: "irpf", contract: retained.percents.map(value => `${value} %`).join(", "), ledger: "не задано",
      note: "В договоре есть удержание IRPF, в Ledger для договора оно не задано." });
  }
  return rows;
}
