import { document } from "../../../core/documents/model.ts";
import { original, expense } from "../../../core/expenses/contracts.ts";
import { quarterVersion } from "../../../core/export/model.ts";
import { registryRecord } from "../../../core/registry/model.ts";
import { archiveRecord, validateDeclarationPeriod, type ArchiveRecord } from "../../../core/tax-archive/model.ts";
import { nominalPeriod, obligationKey } from "../../../core/tax-planning/calendar.ts";
import { paymentMatch, profile, savedForecast, scenario } from "../../../core/tax-planning/model.ts";
import { openBillingStore } from "../billing/store.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";

import { parseJson as parse, requireIntegrity } from "./integrity.ts";
import { verifyPersistedData } from "./persisted-data.ts";
import { verifyConfirmedPayments } from "./reconciliation.ts";

function checkFile(content: unknown, digest: string, size?: number) {
  requireIntegrity(content instanceof Uint8Array && (size === undefined || content.length === size) && sha256(content) === digest);
}

function verifyArchive(db: ImportDatabase) {
  const records = new Map<string, ArchiveRecord>();
  for (const row of db.prepare("SELECT id, kind, period_id, body, content FROM main.ledger_tax_archive").all()) {
    const record = archiveRecord.parse(parse(row.body));
    requireIntegrity(record.id === row.id && record.kind === row.kind &&
      ("periodId" in record ? record.periodId : null) === row.period_id);
    if ("sha256" in record) checkFile(row.content, record.sha256, record.bytes);
    records.set(record.id, record);
  }
  for (const record of records.values()) {
    if (record.kind === "period") continue;
    const period = records.get(record.periodId);
    requireIntegrity(period?.kind === "period");
    function linked(id: string, kind: ArchiveRecord["kind"]) {
      const match = records.get(id);
      requireIntegrity(match?.kind === kind && "periodId" in match && match.periodId === period?.id);
      return match;
    }
    if ("documentId" in record) linked(record.documentId, "document");
    if ("declarationId" in record) linked(record.declarationId, "declaration");
    if (record.kind === "declaration") validateDeclarationPeriod(record.model, period);
    if (record.kind === "submission" && record.packageId !== null) {
      const exported = linked(record.packageId, "package");
      requireIntegrity(exported.kind === "package" && exported.declarationId === record.declarationId &&
        Date.parse(exported.exportedAt) <= Date.parse(record.submittedAt));
    }
    if (record.kind === "answer") {
      const request = linked(record.requestId, "request");
      requireIntegrity(request.kind === "request" && request.receivedOn <= record.sentOn);
    }
  }
  return records;
}

function verifyRegistry(db: ImportDatabase) {
  const records = db.prepare("SELECT id, kind, body FROM main.ledger_registry_records").all().map(row => {
    const record = registryRecord.parse(parse(row.body));
    requireIntegrity(record.id === row.id && record.kind === row.kind);
    return record;
  });
  const keys = new Map(records.map(record => [`${record.kind}:${record.id}`, record]));
  const file = db.prepare("SELECT content FROM main.ledger_registry_files WHERE id=?");
  const files = new Set<string>();
  for (const record of records) {
    if (record.kind === "client") requireIntegrity(keys.has(`business:${record.businessId}`));
    if (record.kind === "project" || record.kind === "contract" || record.kind === "jiraConnection") {
      requireIntegrity(keys.has(`client:${record.clientId}`));
    }
    if (record.kind === "contractVersion" || record.kind === "rate") requireIntegrity(keys.has(`contract:${record.contractId}`));
    if (record.kind === "rate") requireIntegrity(keys.has(`project:${record.projectId}`));
    if (record.kind === "signedFile") {
      requireIntegrity(keys.has(`contractVersion:${record.versionId}`));
    }
    if (record.kind === "employmentDocument") {
      // A later contour change blocks serving the document, while backups retain its original.
      const contract = keys.get(`contract:${record.contractId}`);
      const setting = keys.get(`settlement:${record.contractId}`);
      requireIntegrity(contract?.kind === "contract" && contract.clientId === record.clientId &&
        setting?.kind === "settlement" && setting.contractId === record.contractId && setting.clientId === record.clientId);
    }
    if (record.kind === "signedFile" || record.kind === "employmentDocument") {
      requireIntegrity(!files.has(record.id));
      checkFile(file.get(record.id)?.content, record.sha256, record.bytes);
      files.add(record.id);
    }
  }
  requireIntegrity(db.prepare("SELECT count(*) AS total FROM main.ledger_registry_files").get()?.total === files.size);
}

function verifyPlanning(db: ImportDatabase, archive: Map<string, ArchiveRecord>) {
  const profiles = new Map(db.prepare("SELECT id, taxpayer_id, body FROM main.ledger_tax_planning_profiles").all().map(row => {
    const record = profile.parse(parse(row.body));
    requireIntegrity(record.id === row.id && record.taxpayerId === row.taxpayer_id);
    return [record.id, record];
  }));
  const scenarios = new Map(db.prepare("SELECT id, taxpayer_id, body FROM main.ledger_tax_planning_scenarios").all().map(row => {
    const record = scenario.parse(parse(row.body));
    requireIntegrity(record.id === row.id && record.taxpayerId === row.taxpayer_id);
    return [record.id, record.taxpayerId];
  }));
  for (const row of db.prepare("SELECT id FROM main.ledger_tax_planning_profile_closures").all()) {
    requireIntegrity(profiles.has(String(row.id)));
  }
  const annualObligations = new Map<string, { taxpayerId: string; year: number }>();
  for (const row of db.prepare("SELECT id, taxpayer_id, body FROM main.ledger_tax_planning_forecasts").all()) {
    const record = savedForecast.parse(parse(row.body));
    const { taxpayerId, profileId, scenarioId } = record.selection;
    const storedProfile = profiles.get(profileId);
    requireIntegrity(record.id === row.id && taxpayerId === row.taxpayer_id && record.profile.id === profileId &&
      record.profile.taxpayerId === taxpayerId && storedProfile?.taxpayerId === taxpayerId &&
      (scenarioId ? (scenarios.get(scenarioId) === taxpayerId && record.scenario?.id === scenarioId &&
        record.scenario.taxpayerId === taxpayerId) : record.scenario === null));
    const { basis, deadline, forms, period, rule } = record.result;
    if (basis.kind === "confirmed" && rule.id === "vat-annual" && forms.length === 0 && period && deadline) {
      const expected = nominalPeriod(record.profile, record.selection.on);
      requireIntegrity(storedProfile.regime.rule === "vat-annual" && record.profile.regime.rule === "vat-annual" &&
        period.year === expected.year && period.from === expected.from && period.through === expected.through);
      annualObligations.set(obligationKey(record), { taxpayerId, year: period.year });
    }
  }
  for (const row of db.prepare("SELECT payment_id, obligation FROM main.ledger_tax_planning_annual_payments").all()) {
    const obligation = annualObligations.get(String(row.obligation));
    const payment = archive.get(String(row.payment_id));
    requireIntegrity(obligation && payment?.kind === "payment");
    const period = archive.get(payment.periodId);
    const declaration = archive.get(payment.declarationId);
    requireIntegrity(period?.kind === "period" && period.code === "0A" && period.year === obligation.year &&
      period.taxpayerId === obligation.taxpayerId && declaration?.kind === "declaration" &&
      declaration.model !== "100" && declaration.model !== "390");
  }
  const bank = db.prepare("SELECT date, currency, minor FROM main.ledger_bank_operations WHERE account=? AND id=?");
  for (const row of db.prepare("SELECT * FROM main.ledger_tax_planning_bank_matches").all()) {
    const match = paymentMatch.parse(parse(row.body));
    const payment = archive.get(match.paymentId);
    const operation = bank.get(match.account, match.operationId);
    requireIntegrity(match.paymentId === row.payment_id && match.account === row.account &&
      match.operationId === row.operation_id && payment?.kind === "payment" &&
      operation?.date === payment.paidOn && operation.currency === "EUR" && operation.minor === "-" + payment.minor);
  }
}

export function verifyLedgerData(db: ImportDatabase) {
  verifyRegistry(db);
  for (const row of db.prepare("SELECT record, record_hash, pdf, pdf_hash FROM main.imported_invoices").all()) {
    checkFile(row.record, String(row.record_hash));
    checkFile(row.pdf, String(row.pdf_hash));
  }
  for (const row of db.prepare("SELECT project_id, id, details FROM main.ledger_expenses").all()) {
    const record = expense.safeParse(parse(row.details));
    requireIntegrity(record.success && record.data.id === row.id && record.data.projectId === row.project_id);
  }
  for (const row of db.prepare("SELECT * FROM main.ledger_expense_originals").all()) {
    const record = original.parse(parse(row.details));
    requireIntegrity(record.id === row.id && record.projectId === row.project_id && record.expenseId === row.expense_id);
    checkFile(row.bytes, record.sha256, record.size);
  }
  const readDocumentFile = db.prepare("SELECT bytes FROM main.ledger_documents WHERE id=?");
  for (const row of db.prepare("SELECT id, details FROM main.ledger_documents").all()) {
    const record = document.safeParse(parse(row.details));
    requireIntegrity(record.success && record.data.id === row.id);
    checkFile(readDocumentFile.get(record.data.id)?.bytes, record.data.sha256, record.data.bytes);
  }
  const storedOriginal = db.prepare("SELECT details FROM main.ledger_expense_originals WHERE project_id=? AND id=?");
  const billing = openBillingStore(db);
  for (const row of db.prepare("SELECT contract_id, month, version FROM main.ledger_billing_versions").all()) {
    const record = billing.version({ contractId: String(row.contract_id), month: String(row.month), version: Number(row.version) });
    requireIntegrity(record);
    if (record.confirmationId) requireIntegrity(billing.confirmation(record, record.confirmationId));
    for (const compensation of record.calculation.compensations) {
      for (const reference of compensation.originals) {
        const linked = original.parse(parse(storedOriginal.get(compensation.projectId, reference.id)?.details));
        requireIntegrity(linked.expenseId === compensation.expenseId && linked.sha256 === reference.sha256);
      }
    }
  }
  for (const document of billing.readOriginals()) document.bytes.fill(0);
  verifyConfirmedPayments(db);
  verifyPersistedData(db);
  const archive = verifyArchive(db);
  verifyPlanning(db, archive);
  const links = [...archive.values()].filter(row => row.kind === "quarterExport");
  const exports = new Set<string>();
  for (const row of db.prepare("SELECT * FROM main.ledger_gestoria_exports").all()) {
    const record = quarterVersion.parse(parse(row.metadata));
    requireIntegrity(record.id === row.id && record.projectId === row.project_id && record.taxpayerId === row.taxpayer_id &&
      record.year === row.year && record.quarter === row.quarter && record.version === row.version);
    exports.add(record.id);
    checkFile(row.xlsx, record.xlsx.sha256, record.xlsx.bytes);
    checkFile(row.zip, record.zip.sha256, record.zip.bytes);
    for (const link of links.filter(link => link.quarterId === record.id)) {
      const period = archive.get(link.periodId);
      requireIntegrity(link.id === `quarter-${sha256(record.id)}` && period?.kind === "period"
        && period.taxpayerId === record.taxpayerId && period.year === record.year && period.code === `${record.quarter}T`);
    }
  }
  requireIntegrity(links.every(link => exports.has(link.quarterId)));
}
