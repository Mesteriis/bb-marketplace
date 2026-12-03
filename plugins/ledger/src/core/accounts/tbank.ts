// T-Bank «Bank Statement» for an owner account: the account and contract it belongs to and the available balance it
// reports. Statements of current accounts and credit cards both carry «About the product», so a statement is accepted
// by its numbers only; the account prefix merely hints at the kind in a refusal. Header labels and values may come on
// one line or on separate ones, so the header is read from the whole text with spaces normalised.
import { parseTbankStatement, statementOperations } from "../payroll/statement.ts";
import { AccountError, type OwnerAccount } from "./model.ts";
import type { AccountStatement } from "./statement.ts";

export type TbankHeader = {
  /** 40817/40820 are current accounts of individuals; another prefix (a credit card's 47427) suggests a card. */
  kindHint: "credit" | "current" | null;
  contractNumber: string | null;
  accountNumber: string | null;
  /** «Amount of available balance as <date>»: for a credit card, what is left of the limit. */
  available: { on: string; minor: string } | null;
};

const isoDay = (day: string) => day.split(".").reverse().join("-");
const lastFour = (value: string) => `•• ${value.slice(-4)}`;

export function tbankHeader(lines: readonly string[]): TbankHeader {
  const text = lines.join(" ").replace(/[\s   ]+/gu, " ");
  const contract = /Contract number: ?([0-9A-Za-z/-]+)/.exec(text);
  const account = /Personal account number: ?(\d{20})\b/.exec(text);
  const available = /Amount of available balance as (\d{2}\.\d{2}\.\d{4}): ?([+-]?)(\d{1,3}(?: \d{3})+|\d+)[.,](\d{2}) ?₽/.exec(text);
  return {
    kindHint: account ? (/^408(17|20)/.test(account[1]) ? "current" : "credit") : null,
    contractNumber: contract?.[1] ?? null,
    accountNumber: account?.[1] ?? null,
    available: available ? { on: isoDay(available[1]),
      minor: BigInt(available[2] + available[3].replaceAll(" ", "") + available[4]).toString() } : null,
  };
}

/** Operations and the balance of a T-Bank statement, refused unless it is the chosen account's statement. */
export function tbankStatementFor(account: OwnerAccount, lines: readonly string[]): AccountStatement {
  const header = tbankHeader(lines);
  const own = account.requisites?.scheme === "ru" ? account.requisites.account : null;
  const contract = account.credit?.contractNumber ?? null;
  if (!own && !contract) {
    throw new AccountError("conflict",
      "Заполните реквизиты счёта: справку Т-Банка можно загрузить только в счёт с тем же номером счёта или договора.");
  }
  const sameAccount = own !== null && header.accountNumber === own;
  const sameContract = contract !== null && header.contractNumber === contract;
  if (!sameAccount && !sameContract) {
    const describe = (number: string | null, agreement: string | null) => [number && `счёт ${lastFour(number)}`,
      agreement && `договор ${lastFour(agreement)}`].filter(Boolean).join(" и ") || "номер не найден";
    const hint = header.kindHint === "credit" && account.kind !== "credit"
      ? " Похоже, это справка кредитной карты, а выбран текущий счёт."
      : header.kindHint === "current" && account.kind === "credit" ? " Похоже, это справка текущего счёта, а выбран счёт кредитной карты." : "";
    throw new AccountError("conflict", `Справка относится к другому счёту: в справке ${describe(header.accountNumber,
      header.contractNumber)}, в карточке — ${describe(own, contract)}.${hint}`);
  }
  const operations = statementOperations(account.id, parseTbankStatement(lines));
  const available = header.available && BigInt(header.available.minor);
  // A credit card's balance is minus its debt: the limit less what is still available.
  const minor = available === null ? null
    : account.kind === "credit" && account.credit ? available - BigInt(account.credit.limitMinor) : available;
  return {
    operations,
    balances: minor === null || !header.available ? []
      : [{ currency: "RUB", product: "", on: header.available.on, minor: minor.toString() }],
  };
}
