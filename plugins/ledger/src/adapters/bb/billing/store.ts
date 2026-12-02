import { calculationTotal, issuanceChannel } from "../../../core/billing/calculation.ts";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { BillingError, document, manual, saved } from "../../../core/billing/contracts.ts";
import type { BillingKey, Compensation, documentKey, upload, versionKey } from "../../../core/billing/contracts.ts";
import { reconciliationInvoiceNumber } from "../../../core/reconciliation/invoice.ts";
import { annualInvoiceNumberTaken } from "./number-series.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";

type Version = z.infer<typeof saved>;
type Document = z.infer<typeof document>;

export function openBillingStore(db: ImportDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_billing_versions (
      contract_id TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
      PRIMARY KEY (contract_id, month, version)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_billing_confirmations (
      id TEXT PRIMARY KEY NOT NULL, contract_id TEXT NOT NULL, month TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_billing_documents (
      contract_id TEXT NOT NULL, month TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL,
      body TEXT NOT NULL CHECK(json_valid(body)), pdf BLOB NOT NULL,
      PRIMARY KEY (contract_id, month, version, revision),
      FOREIGN KEY (contract_id, month, version) REFERENCES ledger_billing_versions(contract_id, month, version)
    ) STRICT;
  `);
  const latest = db.prepare("SELECT body FROM ledger_billing_versions WHERE contract_id=? AND month=? ORDER BY version DESC LIMIT 1");
  const byVersion = db.prepare("SELECT body FROM ledger_billing_versions WHERE contract_id=? AND month=? AND version=?");
  const insert = db.prepare("INSERT INTO ledger_billing_versions VALUES (?, ?, ?, ?)");
  const revisions = db.prepare("SELECT body FROM ledger_billing_documents WHERE contract_id=? AND month=? AND version=? ORDER BY revision");
  const addDocument = db.prepare("INSERT INTO ledger_billing_documents VALUES (?, ?, ?, ?, ?, ?)");
  const getDocument = db.prepare("SELECT body,pdf FROM ledger_billing_documents WHERE contract_id=? AND month=? AND version=? AND revision=?");
  const addConfirmation = db.prepare("INSERT INTO ledger_billing_confirmations VALUES (?, ?, ?, ?)");
  const getConfirmation = db.prepare("SELECT body FROM ledger_billing_confirmations WHERE id=? AND contract_id=? AND month=?");
  const allKeys = db.prepare("SELECT contract_id,month,version,revision FROM ledger_billing_documents ORDER BY contract_id,month,version,revision");

  const pending = db.prepare(`
    SELECT v.month, v.version, v.body
    FROM ledger_billing_versions v
    WHERE v.contract_id=? AND v.month>=? AND v.month<?
      AND v.version=(SELECT max(n.version) FROM ledger_billing_versions n
        WHERE n.contract_id=v.contract_id AND n.month=v.month)
      AND NOT EXISTS (SELECT 1 FROM ledger_billing_documents d
        WHERE d.contract_id=v.contract_id AND d.month=v.month AND d.version=v.version
          AND json_extract(d.body, '$.kind')='issued')
    ORDER BY v.month
  `);

  const claimedExpense = db.prepare(`
    SELECT 1
    FROM ledger_billing_versions v
    JOIN json_each(v.body, '$.calculation.compensations') expense
    JOIN json_each(?) requested
      ON json_extract(expense.value, '$.projectId')=json_extract(requested.value, '$.projectId')
      AND json_extract(expense.value, '$.expenseId')=json_extract(requested.value, '$.expenseId')
    WHERE (v.contract_id<>? OR v.month<>?)
      AND (v.version=(SELECT max(n.version) FROM ledger_billing_versions n
        WHERE n.contract_id=v.contract_id AND n.month=v.month)
        OR EXISTS (SELECT 1 FROM ledger_billing_documents d
          WHERE d.contract_id=v.contract_id AND d.month=v.month AND d.version=v.version
            AND json_extract(d.body, '$.kind')='issued'))
    LIMIT 1
  `);

  function assertExpensesAvailable(key: BillingKey, expenses: readonly Pick<Compensation, "projectId" | "expenseId">[]) {
    if (!expenses.length) return;
    const keys = expenses.map(({ projectId, expenseId }) => ({ projectId, expenseId }));
    if (claimedExpense.get(JSON.stringify(keys), key.contractId, key.month)) {
      throw new BillingError("conflict", "Расход уже включён в другой расчёт.");
    }
  }

  function readVersion(row: Record<string, unknown> | undefined, key: BillingKey, version?: number) {
    if (!row) return null;
    const value = saved.parse(JSON.parse(String(row.body)));
    if (value.contractId !== key.contractId || value.month !== key.month || (version !== undefined && value.version !== version)
      || value.digest !== sha256(JSON.stringify(value.calculation))) throw new Error("Повреждён сохранённый расчёт.");
    return value;
  }

  function current(key: BillingKey) {
    return readVersion(latest.get(key.contractId, key.month), key);
  }

  function version(key: z.infer<typeof versionKey>) {
    return readVersion(byVersion.get(key.contractId, key.month, key.version), key, key.version);
  }

  function documents(key: z.infer<typeof versionKey>) {
    return revisions.all(key.contractId, key.month, key.version).map(row => document.parse(JSON.parse(String(row.body))));
  }

  function readFile(key: z.infer<typeof documentKey>) {
    const row = getDocument.get(key.contractId, key.month, key.version, key.revision);
    if (!row) return null;
    const metadata = document.parse(JSON.parse(String(row.body)));
    if (metadata.contractId !== key.contractId || metadata.month !== key.month || metadata.version !== key.version
      || metadata.revision !== key.revision || !(row.pdf instanceof Uint8Array)
      || metadata.bytes !== row.pdf.length || metadata.sha256 !== sha256(row.pdf)) {
      throw new Error("Оригинал счёта не прошёл проверку целостности.");
    }
    return { metadata, bytes: Buffer.from(row.pdf) };
  }

  return {
    current, version, documents, readFile, assertExpensesAvailable,
    *readExpected(contractId: string, from: string, until: string) {
      for (const row of pending.all(contractId, from.slice(0, 7), until.slice(0, 7))) {
        const close = readVersion(row, { contractId, month: String(row.month) }, Number(row.version));
        if (close && BigInt(calculationTotal(close.calculation).minor) > 0n) {
          yield { id: `${contractId}:${close.month}:${close.version}`, month: close.month };
        }
      }
    },
    confirm(key: BillingKey, snapshot: z.infer<typeof manual>) {
      const id = randomUUID();
      addConfirmation.run(id, key.contractId, key.month, JSON.stringify(snapshot));
      return { id, snapshot };
    },
    confirmation(key: BillingKey, id: string) {
      const row = getConfirmation.get(id, key.contractId, key.month);
      return row ? manual.parse(JSON.parse(String(row.body))) : null;
    },
    close(value: Omit<Version, "version">, expectedVersion: number) {
      return registryTransaction(db, () => {
        assertExpensesAvailable(value, value.calculation.compensations);
        const previous = current(value);
        if (previous?.digest === value.digest) return previous;
        if ((previous?.version ?? 0) !== expectedVersion) throw new BillingError("conflict", "Появилась другая версия расчёта.");
        const next = saved.parse({ ...value, version: expectedVersion + 1 });
        insert.run(next.contractId, next.month, next.version, JSON.stringify(next));
        return next;
      });
    },
    attach(value: Omit<z.infer<typeof upload>, "contentBase64">, bytes: Uint8Array, recordedBy: string, recordedAt: string) {
      return registryTransaction(db, () => {
        const closed = version(value);
        if (!closed) throw new BillingError("not_found", "Версия расчёта не найдена.");
        if (issuanceChannel(closed.calculation) !== value.channel) {
          throw new BillingError("invalid", "Канал выпуска не соответствует договору.");
        }
        if (value.kind === "issued") assertExpensesAvailable(value, closed.calculation.compensations);
        const history = documents(value);
        const issued = history.find(item => item.kind === "issued");
        if ((!issued && value.kind === "signed") || (issued && (
          issued.number !== value.number || issued.issuedOn !== value.issuedOn || issued.reference !== value.reference))) {
          throw new BillingError("conflict", "Сведения о выпуске должны совпадать с зарегистрированным счётом.");
        }
        if (!issued && value.kind === "issued" && annualInvoiceNumberTaken(db, {
          year: Number(value.issuedOn.slice(0, 4)), number: reconciliationInvoiceNumber(value.number),
        }, value)) {
          throw new BillingError("conflict", "Счёт с таким номером за этот год уже зарегистрирован.");
        }
        const sha = sha256(bytes);
        const duplicate = history.find(item => item.kind === value.kind && item.name === value.name && item.sha256 === sha);
        if (duplicate) {
          readFile(duplicate);
          return duplicate;
        }
        const metadata: Document = document.parse({
          ...value, revision: (history.at(-1)?.revision ?? 0) + 1, bytes: bytes.length, sha256: sha, recordedBy, recordedAt,
        });
        addDocument.run(value.contractId, value.month, value.version, metadata.revision, JSON.stringify(metadata), bytes);
        return metadata;
      });
    },
    *readOriginals() {
      for (const row of allKeys.all()) {
        const item = readFile({ contractId: String(row.contract_id), month: String(row.month),
          version: Number(row.version), revision: Number(row.revision) });
        if (!item) throw new Error("Оригинал счёта отсутствует.");
        yield item;
      }
    },
  };
}
