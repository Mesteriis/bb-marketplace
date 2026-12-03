// Payslips of an employment contract, parsed once per file: the result is kept by the file's SHA-256.
// The cache holds only figures (month, totals, payments); it is derived data and is not part of backups.
import { z } from "zod";
import type { PayrollPayslip } from "../../../core/payroll/matching.ts";
import { parsePayslip, type Payslip } from "../../../core/payroll/payslip.ts";
import type { Actor, EmploymentDocument } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import type { createRegistryStore } from "../registry/store.ts";
import { pdfLines } from "./pdf-text.ts";

/** Bump when the parser's output changes: older cached results are parsed again. */
export const payslipParser = 1;
const minor = z.string().regex(/^\d+$/);
const cached = z.strictObject({
  month: z.string().regex(/^\d{4}-\d{2}$/), accruedMinor: minor, withheldMinor: minor, payableMinor: minor, paidMinor: minor,
  payments: z.array(z.strictObject({ number: z.string().regex(/^\d+$/), date: z.iso.date(), minor })),
}).nullable();

type Registry = ReturnType<typeof createRegistryStore>;

export function openPayslips(db: ImportDatabase, registry: Registry) {
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_payroll_payslips (
    sha256 TEXT PRIMARY KEY, parser INTEGER NOT NULL, result TEXT NOT NULL CHECK(json_valid(result))
  ) STRICT`);
  const read = db.prepare("SELECT parser, result FROM ledger_payroll_payslips WHERE sha256=?");
  const write = db.prepare(`INSERT INTO ledger_payroll_payslips VALUES (?, ?, ?)
    ON CONFLICT(sha256) DO UPDATE SET parser=excluded.parser, result=excluded.result`);

  async function parse(actor: Actor, record: EmploymentDocument): Promise<Payslip | null> {
    const saved = read.get(record.sha256);
    if (saved && saved.parser === payslipParser) {
      const value = cached.safeParse(JSON.parse(String(saved.result)));
      if (value.success) return value.data;
    }
    let result: Payslip | null = null;
    if (record.contentType === "application/pdf") {
      const { contentBase64 } = registry.employmentFile(actor, record);
      result = await pdfLines(Buffer.from(contentBase64, "base64")).then(parsePayslip, () => null);
    }
    write.run(record.sha256, payslipParser, JSON.stringify(result));
    return result;
  }

  return {
    /** The latest payslip of each month (by the month it states, else the month it was filed under). */
    async forContract(actor: Actor, selection: { clientId: string; contractId: string }): Promise<PayrollPayslip[]> {
      const records: EmploymentDocument[] = [];
      let after: number | undefined;
      do {
        const page = registry.listEmployment(actor, { clientId: selection.clientId, type: "payslip", after, limit: 100 });
        records.push(...page.items.filter(row => row.contractId === selection.contractId));
        after = page.next ?? undefined;
      } while (after !== undefined);
      const byMonth = new Map<string, PayrollPayslip>();
      for (const record of records) {
        const parsed = await parse(actor, record);
        const month = parsed?.month ?? `${String(record.year).padStart(4, "0")}-${String(record.month).padStart(2, "0")}`;
        byMonth.set(month, { month, document: record.id, payments: parsed?.payments ?? null });
      }
      return [...byMonth.values()];
    },
  };
}
