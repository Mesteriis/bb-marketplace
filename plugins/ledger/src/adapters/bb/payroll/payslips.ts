// Payslips of an employment contract, parsed once per file: the result is kept by the file's SHA-256.
// The cache holds only figures (month, totals, payments); it is derived data and is not part of backups.
import { z } from "zod";
import type { PayrollPayslip } from "../../../core/payroll/matching.ts";
import { parsePayslip, type Payslip } from "../../../core/payroll/payslip.ts";
import type { Actor, EmploymentDocument } from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import type { createRegistryStore } from "../registry/store.ts";
import { pdfLines, PdfTextError } from "./pdf-text.ts";

/** Bump when the parser's output changes: older cached results are parsed again. */
export const payslipParser = 4;
const minor = z.string().regex(/^\d+$/);
const cached = z.strictObject({
  month: z.string().regex(/^\d{4}-\d{2}$/), accruedMinor: minor, withheldMinor: minor, payableMinor: minor, paidMinor: minor,
  ndflMinor: minor.nullable(), taxableYtdMinor: minor.nullable(),
  payments: z.array(z.strictObject({ number: z.string().regex(/^\d+$/), date: z.iso.date(), minor })),
}).nullable();

type Registry = ReturnType<typeof createRegistryStore>;

/** `readLines`: the PDF text reader, replaceable in tests. */
export function openPayslips(db: ImportDatabase, registry: Registry, readLines: (bytes: Uint8Array) => Promise<string[]> = pdfLines) {
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_payroll_payslips (
    sha256 TEXT PRIMARY KEY, parser INTEGER NOT NULL, result TEXT NOT NULL CHECK(json_valid(result))
  ) STRICT`);
  const read = db.prepare("SELECT parser, result FROM ledger_payroll_payslips WHERE sha256=?");
  const write = db.prepare(`INSERT INTO ledger_payroll_payslips VALUES (?, ?, ?)
    ON CONFLICT(sha256) DO UPDATE SET parser=excluded.parser, result=excluded.result`);

  // One parse per file at a time: IRPF and «Россия и резидентство» ask for the same payslips together.
  const parsing = new Map<string, Promise<Payslip | null>>();
  function parse(actor: Actor, record: EmploymentDocument): Promise<Payslip | null> {
    const running = parsing.get(record.sha256);
    if (running) return running;
    const pending = parseOnce(actor, record).finally(() => parsing.delete(record.sha256));
    parsing.set(record.sha256, pending);
    return pending;
  }

  async function parseOnce(actor: Actor, record: EmploymentDocument): Promise<Payslip | null> {
    const saved = read.get(record.sha256);
    if (saved && saved.parser === payslipParser) {
      const value = cached.safeParse(JSON.parse(String(saved.result)));
      if (value.success) return value.data;
    }
    let result: Payslip | null = null;
    if (record.contentType === "application/pdf") {
      try {
        const { contentBase64 } = registry.employmentFile(actor, record);
        result = parsePayslip(await readLines(Buffer.from(contentBase64, "base64")));
      } catch (error) {
        // Only a lasting failure of this file is remembered; a failed read, a limit or a crash is tried again next time.
        if (!(error instanceof PdfTextError && error.lasting)) return null;
      }
    }
    write.run(record.sha256, payslipParser, JSON.stringify(result));
    return result;
  }

  return {
    /**
     * Per month (the one it states, else the one it was filed under): the latest recognized payslip, and the latest
     * unrecognized one when it came later. An unrecognized newer file never hides a recognized one.
     */
    async forContract(actor: Actor, selection: { clientId: string; contractId: string }): Promise<PayrollPayslip[]> {
      return (await latest(actor, selection)).map(row => ({ month: row.month, document: row.document, payments: row.payslip?.payments ?? null }));
    },
    /** The same months with the payslip's figures (accrued, НДФЛ): what the taxes of Russia read. */
    async figuresForContract(actor: Actor, selection: { clientId: string; contractId: string }) {
      return latest(actor, selection);
    },
  };

  /** Per month: the latest recognized payslip, and the latest unrecognized one when it came later. */
  async function latest(actor: Actor, selection: { clientId: string; contractId: string }) {
    const records: EmploymentDocument[] = [];
    let after: number | undefined;
    do {
      const page = registry.listEmployment(actor, { clientId: selection.clientId, type: "payslip", after, limit: 100 });
      records.push(...page.items.filter(row => row.contractId === selection.contractId));
      after = page.next ?? undefined;
    } while (after !== undefined);
    type Row = { month: string; document: string; payslip: Payslip | null };
    const recognized = new Map<string, Row>();
    const unrecognized = new Map<string, Row>();
    for (const record of records) {
      const parsed = await parse(actor, record);
      const month = parsed?.month ?? `${String(record.year).padStart(4, "0")}-${String(record.month).padStart(2, "0")}`;
      if (parsed) {
        recognized.set(month, { month, document: record.id, payslip: parsed });
        unrecognized.delete(month);
      } else unrecognized.set(month, { month, document: record.id, payslip: null });
    }
    return [...recognized.values(), ...unrecognized.values()];
  }
}
