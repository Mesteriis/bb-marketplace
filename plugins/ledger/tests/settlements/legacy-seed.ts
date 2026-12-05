// Data as 3e82031c kept it, written straight into its tables: 5 invoices issued from month calculations, 3 carried over
// from MacTower and 4 bank payments (one partial, one with a bank fee). Synthetic: no real names, numbers or amounts.
// Also used to capture the 3e82031c snapshot fixture with that commit's code.
import { createHash } from "node:crypto";

type Db = { prepare(sql: string): { run(...values: unknown[]): unknown } };
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

export const legacyArchive = "test-archive";
export const issued = [
  { month: "2026-06", number: "4", issuedOn: "2026-07-02", minor: "100000" },
  { month: "2026-07", number: "5", issuedOn: "2026-08-03", minor: "110000" },
  { month: "2026-08", number: "6", issuedOn: "2026-09-02", minor: "120000" },
  { month: "2026-09", number: "7", issuedOn: "2026-10-02", minor: "130000" },
  { month: "2026-10", number: "8", issuedOn: "2026-11-03", minor: "140000" },
];
export const imported = [
  { number: 1, period: "2026-01", minor: "50000" },
  { number: 2, period: "2026-02", minor: "60000" },
  { number: 3, period: "2026-03", minor: "70000" },
];

/** The registry rows go through RPC first: `contractId` with `importedArchive` = `legacyArchive`, settled on `account`. */
export function seedLegacy(db: Db, contractId: string, account: string, issuedArchive: string) {
  const versions = db.prepare("INSERT INTO ledger_billing_versions VALUES (?, ?, ?, ?)");
  const documents = db.prepare("INSERT INTO ledger_billing_documents VALUES (?, ?, ?, ?, ?, ?)");
  const keys: { contractId: string; month: string; version: number; revision: number; sha256: string }[] = [];
  for (const row of issued) {
    const calculation = { kind: "calculated_direct", month: row.month, contractId, versionId: "deal-v1", currency: "EUR", lines: [],
      compensations: [], servicesMinor: row.minor, compensationMinor: "0", totalMinor: row.minor };
    versions.run(contractId, row.month, 1, JSON.stringify({ contractId, month: row.month, version: 1, calculation,
      digest: sha(JSON.stringify(calculation)), closedBy: "ledger-owner", closedAt: `${row.issuedOn}T09:00:00.000Z`, confirmationId: null }));
    const pdf = Buffer.from(`%PDF-1.4\n% Synthetic invoice ${row.number}\n`);
    documents.run(contractId, row.month, 1, 1, JSON.stringify({ contractId, month: row.month, version: 1, kind: "issued",
      name: `invoice-${row.number}.pdf`, number: row.number, issuedOn: row.issuedOn, channel: "Электронная почта", reference: `REF-${row.number}`,
      revision: 1, sha256: sha(pdf), bytes: pdf.length, recordedBy: "ledger-owner", recordedAt: `${row.issuedOn}T10:00:00.000Z` }), pdf);
    keys.push({ contractId, month: row.month, version: 1, revision: 1, sha256: sha(pdf) });
  }
  const invoices = db.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const row of imported) {
    const record = Buffer.from(`{"synthetic":${row.number}}`);
    const pdf = Buffer.from(`%PDF-1.4\n% Synthetic MacTower ${row.number}\n`);
    invoices.run(legacyArchive, 2026, row.number, row.period, "EUR", row.minor, record, sha(record), pdf, sha(pdf));
  }
  const operations = db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)");
  const payments = db.prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const selection = { clientId: "client", contractId };
  const rows = [
    { id: "p1", date: "2026-07-10", net: "100000", fee: "0", archive: issuedArchive, number: 4, total: "100000", issued: keys[0] },
    { id: "p2", date: "2026-08-10", net: "60000", fee: "0", archive: issuedArchive, number: 5, total: "110000", issued: keys[1] },
    { id: "p3", date: "2026-02-05", net: "50000", fee: "0", archive: legacyArchive, number: 1, total: "50000", issued: undefined },
    { id: "p4", date: "2026-03-05", net: "59500", fee: "500", archive: legacyArchive, number: 2, total: "60000", issued: undefined },
  ];
  for (const row of rows) {
    // The receipt exactly as `reconciliation.confirm` of 3e82031c writes it (the backup check recomputes it).
    const operation = { account, id: row.id, date: row.date, minor: row.net, currency: "EUR", description: "Synthetic client payment" };
    const payment = { netMinor: row.net, feeMinor: row.fee };
    const paid = BigInt(row.net) + BigInt(row.fee);
    const remaining = BigInt(row.total) - paid;
    const balance = { currency: "EUR", totalMinor: row.total, paidMinor: paid.toString(), netMinor: row.net, feeMinor: row.fee,
      remainingMinor: remaining.toString() };
    const reason = remaining > 0n ? "partial_payment" : row.fee !== "0" ? "bank_fee" : null;
    const token = sha(JSON.stringify(["ledger-bank-payment-v1", operation, row.archive, 2026, row.number, payment, balance,
      selection.clientId, selection.contractId, ...row.issued ? [row.issued] : []]));
    operations.run(account, row.id, row.date, row.net, "EUR", "Synthetic client payment");
    payments.run(account, row.id, row.archive, 2026, row.number, row.net, row.fee, token, JSON.stringify({
      operation, invoice: { archive: row.archive, year: 2026, number: row.number }, payment, balance, token,
      ...row.issued ? { issued: row.issued } : {}, selection, reason }));
  }
}
