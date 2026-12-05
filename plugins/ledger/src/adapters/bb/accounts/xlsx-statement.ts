// An XLSX bank statement: the bank is told by the column titles of the first sheet (BBVA or Santander). An explicit
// format of another bank is refused rather than read as the wrong bank.
import { AccountError } from "../../../core/accounts/model.ts";
import type { AccountStatement } from "../../../core/accounts/statement.ts";
import { bbvaHeaderRow, parseBbvaRows } from "./bbva-xlsx.ts";
import { parseSantanderRows, santanderHeaderRow } from "./santander-xlsx.ts";
import { workbookRows } from "./xlsx-reader.ts";

export type WorkbookFormat = "xlsx" | "bbva-xlsx" | "santander-xlsx";
const banks = { "bbva-xlsx": "BBVA", "santander-xlsx": "Santander" } as const;

export function readBankWorkbook(account: string, bytes: Uint8Array, requested: WorkbookFormat, options: { iban?: string } = {}):
  { format: Exclude<WorkbookFormat, "xlsx">; statement: AccountStatement } {
  const rows = workbookRows(bytes);
  const detected = bbvaHeaderRow(rows) >= 0 ? "bbva-xlsx" : santanderHeaderRow(rows) >= 0 ? "santander-xlsx" : undefined;
  if (!detected) {
    throw new AccountError("invalid", "На первом листе файла нет строки заголовков выписки BBVA («F.Valor, Fecha, Concepto…») "
      + "или Santander («Fecha operación, Fecha valor, Concepto…»).");
  }
  if (requested !== "xlsx" && requested !== detected) {
    throw new AccountError("invalid", `Это выписка ${banks[detected]}, а выбран формат ${banks[requested]} XLSX.`);
  }
  const statement = detected === "bbva-xlsx" ? parseBbvaRows(account, rows) : parseSantanderRows(account, rows, options);
  return { format: detected, statement };
}
