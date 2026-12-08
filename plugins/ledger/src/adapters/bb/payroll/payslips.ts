// Payslips of an employment contract, parsed once per file: the result is kept by the file's SHA-256.
// The cache holds only figures (month, totals, payments); it is derived data and is not part of backups. It is written when
// a payslip is uploaded and at the start (`remember`), never by a read (small slice 12): a read without a kept result
// parses the file itself and keeps it in memory only, so a wiped cache or a restored copy gives the same answers.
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
  // What a read parsed with nothing kept: in memory only, by file and parser (a lasting result; a failed read is tried again).
  const parsed = new Map<string, Payslip | null>();
  function parse(actor: Actor, record: EmploymentDocument, keep = false): Promise<Payslip | null> {
    const key = `${record.sha256}\u0000${String(keep)}`;
    const running = parsing.get(key);
    if (running) return running;
    const pending = parseOnce(actor, record, keep).finally(() => parsing.delete(key));
    parsing.set(key, pending);
    return pending;
  }

  function keptResult(sha256: string): { value: Payslip | null } | null {
    const saved = read.get(sha256);
    if (!saved || saved.parser !== payslipParser) return null;
    const value = cached.safeParse(JSON.parse(String(saved.result)));
    return value.success ? { value: value.data } : null;
  }

  /** `keep` — the upload's and the start's step writes the result; a read never does. */
  async function parseOnce(actor: Actor, record: EmploymentDocument, keep: boolean): Promise<Payslip | null> {
    const saved = keptResult(record.sha256);
    if (saved) return saved.value;
    let result: Payslip | null;
    if (parsed.has(record.sha256)) result = parsed.get(record.sha256)!;
    else {
      result = null;
      if (record.contentType === "application/pdf") {
        try {
          const { contentBase64 } = registry.employmentFile(actor, record);
          result = parsePayslip(await readLines(Buffer.from(contentBase64, "base64")));
        } catch (error) {
          // Only a lasting failure of this file is remembered; a failed read, a limit or a crash is tried again next time
          // (the keeping step says it, a read reads the file as not recognized).
          if (!(error instanceof PdfTextError && error.lasting)) {
            if (keep) throw error;
            return null;
          }
        }
      }
      parsed.set(record.sha256, result);
    }
    if (keep) write.run(record.sha256, payslipParser, JSON.stringify(result));
    return result;
  }

  /** Every payslip of every employment contract, page by page. */
  function everyPayslip(actor: Actor) {
    const records: EmploymentDocument[] = [];
    let clientsAfter: number | undefined;
    do {
      const clients = registry.list(actor, "client", { after: clientsAfter, limit: 100 });
      for (const client of clients.items) {
        let after: number | undefined;
        do {
          const page = registry.listEmployment(actor, { clientId: client.id, type: "payslip", after, limit: 100 });
          records.push(...page.items);
          after = page.next ?? undefined;
        } while (after !== undefined);
      }
      clientsAfter = clients.next ?? undefined;
    } while (clientsAfter !== undefined);
    return records;
  }

  return {
    /** Parses and keeps every payslip not kept yet: after an upload and at the start, never in a read. */
    async remember(actor: Actor) {
      let failed = 0;
      for (const record of everyPayslip(actor)) {
        // A passing failure (the reader stopped by a reload of the plugin, a busy machine) is tried once more a second later.
        const keep = () => parse(actor, record, true);
        await keep().catch(() => new Promise(done => setTimeout(done, 1000)).then(keep)).catch(() => { failed += 1; });
      }
      if (failed) throw new Error(`Не разобрано листков: ${String(failed)}; повтор — при следующей записи реестра или старте.`);
    },
    /** «К выплате» by month over every payslip (the larger of two files of one month): what the budget's forecast reads. */
    async payable(actor: Actor): Promise<{ month: string; payableMinor: string }[]> {
      const byMonth = new Map<string, bigint>();
      for (const record of everyPayslip(actor)) {
        const value = await parse(actor, record);
        if (!value) continue;
        const minor = BigInt(value.payableMinor);
        if (minor > (byMonth.get(value.month) ?? -1n)) byMonth.set(value.month, minor);
      }
      return [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, minor]) => ({ month, payableMinor: minor.toString() }));
    },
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
