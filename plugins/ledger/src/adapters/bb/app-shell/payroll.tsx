import { payrollRpcSchemas } from "../../../core/payroll/contract.ts";
import { PayrollReconciliation, type PayrollStatement } from "../../../ui/payroll/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

async function encode(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(binary);
}

/** A PDF goes to the server as base64, a CSV as its text; anything else is refused before upload. */
async function readStatement(file: File): Promise<PayrollStatement> {
  if (!file.size || file.size > 5 * 1024 * 1024) throw new Error("Файл выписки должен быть не больше 5 МиБ.");
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return { format: "pdf", content: await encode(file) };
  if (file.type === "text/csv" || name.endsWith(".csv")) return { format: "csv", content: await file.text() };
  throw new Error("Выберите справку PDF или выписку CSV.");
}

/** The employment contract's «Банковская сверка»: the payroll RPC behind the screen. */
export function ConnectedPayroll({ call, clientId, contractId, account, currency, month }: Pick<LedgerScreenProps, "call"> & {
  clientId: string; contractId: string; account: string; currency: string; month: string;
}) {
  const scope = { clientId, contractId };
  const { data, refresh } = useFinanceData(async () =>
    payrollRpcSchemas["payroll.view"].output.parse(await call("payroll.view", scope)));
  return <PayrollReconciliation account={account} currency={currency} month={month} view={data} readFile={readStatement}
    previewImport={async statement => payrollRpcSchemas["payroll.previewImport"].output.parse(
      await call("payroll.previewImport", { ...scope, ...statement }))}
    applyImport={async (statement, confirmation) => {
      await call("payroll.applyImport", { ...scope, ...statement, confirmation });
      await refresh();
    }}
    mark={async (operation, action) => {
      await call("payroll.mark", { ...scope, operation, action });
      await refresh();
    }} />;
}
