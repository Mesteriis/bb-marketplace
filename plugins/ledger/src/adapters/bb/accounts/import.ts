// Statement import into any owner account: preview with a token, then apply; repeated operations are not added.
// An account that settles a contract imports exactly as before, under that contract.
import { AccountError } from "../../../core/accounts/model.ts";
import { parseRevolut } from "../../../core/accounts/revolut.ts";
import type { AccountStatement } from "../../../core/accounts/statement.ts";
import type { StatementFormat } from "../../../core/accounts/contract.ts";
import { tbankStatementFor } from "../../../core/accounts/tbank.ts";
import { parseStatement } from "../../../core/reconciliation/csv.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { pdfLines } from "../payroll/pdf-text.ts";
import type { AccountingContext } from "../reconciliation/accounting.ts";
import type { createReconciliation } from "../reconciliation/service.ts";
import type { AccountStore } from "./store.ts";
import { readBankWorkbook } from "./xlsx-statement.ts";

type Input = { id: string; format: StatementFormat; content: string };

const bytesOf = (content: string) => {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw new AccountError("invalid", "Файл выписки передан не в base64.");
  return Buffer.from(content, "base64");
};

export function createAccountImport(deps: {
  store: AccountStore; bank: ReturnType<typeof createReconciliation>; accounting: AccountingContext;
}) {
  const { store, bank, accounting } = deps;

  async function read({ id, format, content }: Input) {
    const stored = store.find(id);
    if (!stored) throw new AccountError("not_found", "Счёт владельца не найден.");
    if (stored.account.kind === "cash") throw new AccountError("invalid", "Кошелёк наличных ведётся сверкой остатка: выписка в него не загружается.");
    let statement: AccountStatement;
    let readAs: StatementFormat = format;
    if (format === "csv") statement = { operations: parseStatement(id, content), balances: [] };
    else if (format === "revolut-csv") statement = parseRevolut(id, content);
    else if (format === "xlsx" || format === "bbva-xlsx" || format === "santander-xlsx") {
      // A file of another account is refused by its IBAN where the bank prints it (Santander).
      const own = stored.account.requisites;
      ({ format: readAs, statement } = readBankWorkbook(id, bytesOf(content), format, own?.scheme === "sepa" ? { iban: own.iban } : {}));
    } else statement = tbankStatementFor(stored.account, await pdfLines(bytesOf(content)));
    const foreign = [...new Set(statement.operations.map(row => row.currency))]
      .filter(currency => !stored.account.currencies.includes(currency));
    if (foreign.length) {
      throw new AccountError("invalid", `В выписке есть валюта, которой нет у счёта: ${foreign.join(", ")}. Добавьте её в карточке счёта.`);
    }
    const closed = stored.account.closedOn;
    if (closed && statement.operations.some(row => row.date > closed)) {
      throw new AccountError("conflict", `Счёт закрыт ${closed.split("-").reverse().join(".")}: в выписке есть операции позже закрытия.`);
    }
    const settlement = accounting.byAccount(id);
    const scope = settlement ? { clientId: settlement.clientId, contractId: settlement.contractId } : undefined;
    return { statement, scope, format: readAs };
  }

  function preview(id: string, { statement, scope, format }: Awaited<ReturnType<typeof read>>) {
    const planned = bank.previewOperations(id, statement.operations, scope);
    const token = sha256(JSON.stringify(["ledger-account-import-v1", planned.token, statement.balances]));
    return { planned, result: { ...planned, token, format, operations: statement.operations.length, balances: statement.balances,
      skipped: statement.skipped ?? {} } };
  }

  return {
    async previewImport(input: Input) {
      return preview(input.id, await read(input)).result;
    },
    async applyImport(input: Input & { confirmation: string }) {
      const statement = await read(input);
      const { planned, result } = preview(input.id, statement);
      if (result.token !== input.confirmation) throw new AccountError("conflict", "Предпросмотр импорта устарел.");
      const { alongside: _, ...applied } = bank.applyOperations(input.id, statement.statement.operations, planned.token, statement.scope,
        () => store.recordBalances(input.id, statement.statement.balances));
      return { ...result, counts: applied.counts, conflicts: applied.conflicts };
    },
  };
}
