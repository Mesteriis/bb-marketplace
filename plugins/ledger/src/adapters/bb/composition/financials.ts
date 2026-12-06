import { calculationTotal } from "../../../core/billing/calculation.ts";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { quarterRpcSchemas, type BillingExportPort } from "../../../core/export/model.ts";
import { type Actor } from "../../../core/registry/model.ts";
import type { TaxFinancials } from "../../../core/tax-planning/calculation.ts";
import type { openBillingStore } from "../billing/store.ts";
import { QuarterExportError, type createQuarterExport } from "../export/service.ts";
import type { createRegistryStore } from "../registry/store.ts";
import type { ledgerConfig } from "./config.ts";
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { invoiceOriginals } from "../invoices/originals.ts";
import { openInvoicePrints } from "../invoices/prints.ts";
import { manualTaxRows } from "../spain-tax/manual-sales.ts";
import { filings, listsOf, placeSales, type Held } from "../spain-tax/placed-sales.ts";
/** Invoice numbers in their natural order (2 before 10); one collator, not one per comparison. */
const byNumber = new Intl.Collator("ru", { numeric: true }).compare;

export function issuedBilling(store: ReturnType<typeof openBillingStore>, registry: ReturnType<typeof createRegistryStore>,
  owner: Actor, config: ReturnType<typeof ledgerConfig>, db?: ImportDatabase): BillingExportPort {
  const quarterContractId = config.contractId;
  return {
    readExpected({ projectId, from, until }) {
      return projectId === config.billingProjectId ? store.readExpected(quarterContractId, from, until) : [];
    },
    *readIssued({ projectId, from, until }) {
      if (!config.billingProjectId || projectId !== config.billingProjectId) return;
      const invoices = new Map<string, { issued: ReturnType<typeof store.version>; originals: {
        id: string; name: string; mediaType: string; sha256: string; bytes: Uint8Array;
      }[]; number: string; issuedOn: string }>();
      for (const { metadata, bytes } of store.readOriginals()) {
        const { contractId, month, version, revision, kind, number, issuedOn, name, sha256 } = metadata;
        if (contractId !== quarterContractId || issuedOn < from || issuedOn >= until) continue;
        const key = `${contractId}:${month}:${version}`;
        if (kind === "issued" && !invoices.has(key)) {
          invoices.set(key, { issued: store.version(metadata), originals: [], number, issuedOn });
        }
        const invoice = invoices.get(key);
        if (!invoice) throw new Error("Версия выпущенного счёта отсутствует.");
        invoice.originals.push({ id: `${key}:${revision}`, name, sha256, mediaType: "application/pdf", bytes });
      }
      // K1c: Ledger documents of the contract in the window by the document's date — invoices, their rectifying
      // invoices and voids (K1 audit: the same documents as 303/349), each with its kept PDF.
      const ledger = db ? ledgerDocuments(db, quarterContractId, from, until) : [];
      if (!invoices.size && !ledger.length) return;
      function nameFor(kind: "contract" | "client", key: string) {
        let after: number | undefined;
        do {
          const page = registry.list(owner, kind, { after, limit: 100 });
          const record = page.items.find(row => row.kind === kind && row.id === key);
          if (record?.kind === "contract" || record?.kind === "client") return record;
          after = page.next ?? undefined;
        } while (after !== undefined);
        throw new Error("Участник выпущенного счёта отсутствует в реестре.");
      }
      const contract = nameFor("contract", quarterContractId);
      if (contract.kind !== "contract") throw new Error("Договор для экспорта отсутствует.");
      const client = nameFor("client", contract.clientId);
      if (client.kind !== "client") throw new Error("Клиент для экспорта отсутствует.");
      for (const [key, { issued, originals, number, issuedOn }] of invoices) {
        if (!issued) throw new Error("Расчёт выпущенного счёта отсутствует.");
        yield { id: key, projectId, number, client: client.name, documentOn: issuedOn, operationOn: issuedOn,
          ...calculationTotal(issued.calculation), taxableBaseMinor: null, vatMinor: null, tax: null, contractRate: null, originals };
      }
      for (const document of ledger) yield { ...document, projectId, client: client.name };
    },
    /**
     * The package against the IVA register before it is issued: the base of the contract's Ledger documents in the
     * window equals what 303/349 place in that quarter; a difference is refused with the explanation.
     */
    check({ from, until }) {
      if (!db) return null;
      // The same rows 303/349 count, per document: the package and the register cannot place a document apart; what
      // still differs is named with its document.
      // A document a provisional list holds is in no package until the owner records the filing: said, never shipped at 0.
      const waiting = heldDocuments(db, quarterContractId).find(row => inQuarter(row.home, from, until) || inQuarter(row.target, from, until)
        || (row.documentOn >= from && row.documentOn < until));
      if (waiting) {
        return `Документ ${waiting.number} удержан до записи подачи 303 за ${["I", "II", "III", "IV"][waiting.home.quarter - 1]} квартал ${waiting.home.year}: `
          + "в пакет не включён — запишите подачу (дата на форме и состав).";
      }
      const documents = ledgerDocuments(db, quarterContractId, from, until);
      const register = new Map<string, bigint>();
      for (const row of taxRows(db).rows) {
        if (row.contractId !== quarterContractId || row.sale.date < from || row.sale.date >= until) continue;
        register.set(row.document, (register.get(row.document) ?? 0n) + BigInt(row.sale.minor));
      }
      for (const document of documents) {
        const inPackage = BigInt(document.taxableBaseMinor ?? document.minor);
        const inRegister = register.get(document.id) ?? 0n;
        register.delete(document.id);
        if (inPackage !== inRegister) {
          return `Пакет расходится с налоговым регистром по документу ${document.number}: в пакете база ${money(inPackage.toString(), document.currency)}, `
            + `в 303/349 квартала ${money(inRegister.toString(), document.currency)}.`;
        }
      }
      const missing = [...register].find(([, minor]) => minor !== 0n);
      return missing ? `В 303/349 квартала есть документ ${missing[0]}, которого нет в пакете (база ${missing[1].toString()}).` : null;
    },
  };
}

/**
 * 303 rows of Ledger documents with their document, placed by the one rule 303 and 349 use (spain-tax/placed-sales.ts):
 * the package of a quarter holds what its 303 holds.
 */
function taxRows(db: ImportDatabase) {
  const lists = listsOf(filings(db));
  const held: Held = new Map();
  const heldBy = new Map<string, NonNullable<ReturnType<Held["get"]>>>();
  const rows = manualTaxRows(db, () => null).flatMap(row => {
    const placed = placeSales([row], lists, held).filter(sale => sale.form !== "349");
    const holding = held.get(`sale:${row.sale.id}`);
    if (!placed.length && holding) heldBy.set(row.document, holding);
    return placed.map(sale => ({ ...row, sale }));
  });
  return { rows, held: heldBy };
}

const inQuarter = (period: { year: number; quarter: number }, from: string, until: string) => {
  const first = `${period.year}-${String(period.quarter * 3 - 2).padStart(2, "0")}-01`;
  return first >= from && first < until;
};

/** The contract's Ledger documents a provisional list holds (review 5): their number, date and periods. */
function heldDocuments(db: ImportDatabase, contractId: string) {
  const { held } = taxRows(db);
  if (!held.size) return [];
  return readInvoiceCatalog(db).invoices.filter(invoice => invoice.source === "manual" && invoice.contractId === contractId).flatMap(invoice => [
    { id: invoice.id, number: invoice.reference ?? invoice.number, documentOn: invoice.issuedOn },
    ...(invoice.rectifications ?? []).map(row => ({ id: row.id, number: row.reference, documentOn: row.on })),
    ...invoice.voided?.reference ? [{ id: invoice.voided.id, number: invoice.voided.reference, documentOn: invoice.voided.on }] : [],
  ]).flatMap(document => {
    const holding = held.get(document.id);
    return holding ? [{ ...document, ...holding }] : [];
  });
}

/**
 * The contract's Ledger documents of the quarter [from, until): issued invoices, rectifying invoices and numbered voids,
 * each in the period 303/349 give it (review of the K1 audit, 1) — `operationOn` is that day, `documentOn` its own date.
 */
function ledgerDocuments(db: ImportDatabase, contractId: string, from: string, until: string) {
  const prints = openInvoicePrints(db, () => new Date().toISOString());
  const pdf = (id: string) => {
    try {
      const file = prints.ensure(id);
      return [{ id: `${id}:print`, name: file.name, mediaType: "application/pdf", sha256: file.sha256, bytes: new Uint8Array(file.bytes) }];
    } catch {
      return [];
    }
  };
  // Per document: the day of its 303 rows, the base and the quota they carry.
  const placed = new Map<string, { day: string; base: bigint; quota: bigint; amends?: { model: "303"; year: number; quarter: number } }>();
  const { rows: counted, held } = taxRows(db);
  for (const row of counted) {
    if (row.contractId !== contractId) continue;
    const entry = placed.get(row.document) ?? { day: row.sale.date, base: 0n, quota: 0n };
    entry.base += BigInt(row.sale.minor);
    entry.quota += BigInt(row.sale.quotaMinor ?? "0");
    // Outside the filed 303 of its period (review 6): that period's rectificativa, named as such in the package.
    if (row.sale.late303) entry.amends = { model: "303", year: row.sale.late303.year, quarter: row.sale.late303.quarter };
    placed.set(row.document, entry);
  }
  const amendment = (entry: { base: bigint; quota: bigint; amends?: { year: number; quarter: number } }) => entry.amends ? {
    amends: { model: "303" as const, year: entry.amends.year, quarter: entry.amends.quarter },
    note: `Se declara en la autoliquidación rectificativa del ${entry.amends.quarter}T ${entry.amends.year}, no en este trimestre: `
      + `base ${euros(entry.base)}, cuota ${euros(entry.quota)}.` } : {};
  const inWindow = (day: string) => day >= from && day < until;
  const rows = [];
  for (const invoice of readInvoiceCatalog(db).invoices) {
    if (invoice.source !== "manual" || invoice.state === "draft" || invoice.contractId !== contractId) continue;
    // An invoice with no sale (suplidos only) still is a document of its operation's period.
    const own = placed.get(invoice.id) ?? { day: invoice.operationOn ?? invoice.issuedOn, base: 0n, quota: 0n };
    if (inWindow(own.day) && !held.has(invoice.id)) {
      rows.push({ id: invoice.id, number: invoice.reference ?? invoice.number, documentOn: invoice.issuedOn, operationOn: own.day,
        currency: invoice.currency, minor: invoice.totalMinor, taxableBaseMinor: own.base.toString(), vatMinor: own.quota.toString(), tax: null, contractRate: null,
        ...amendment(own),
        originals: [...invoiceOriginals(db, invoice.id).map(file => ({ ...file, mediaType: "application/pdf" })), ...pdf(invoice.id)] });
    }
    const corrections = [...(invoice.rectifications ?? []).map(row => ({ id: row.id, reference: row.reference, on: row.on, amountMinor: row.amountMinor })),
      ...invoice.voided?.reference && invoice.voided.amountMinor && !invoice.voided.byRectifications
        ? [{ id: invoice.voided.id, reference: invoice.voided.reference, on: invoice.voided.on, amountMinor: invoice.voided.amountMinor }] : []];
    for (const row of corrections) {
      const part = placed.get(row.id) ?? { day: row.on, base: 0n, quota: 0n };
      if (!inWindow(part.day) || held.has(row.id)) continue;
      rows.push({ id: row.id, number: row.reference, documentOn: row.on, operationOn: part.day, currency: invoice.currency, minor: row.amountMinor,
        taxableBaseMinor: part.base.toString(), vatMinor: part.quota.toString(), tax: null, contractRate: null, ...amendment(part), originals: pdf(row.id) });
    }
  }
  return rows.sort((a, b) => a.documentOn.localeCompare(b.documentOn) || byNumber(a.number, b.number));
}

/** Euros in the package's Spanish: 250,00 €. */
const euros = (minor: bigint) => {
  const digits = (minor < 0n ? -minor : minor).toString().padStart(3, "0");
  return `${minor < 0n ? "-" : ""}${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, ".")},${digits.slice(-2)} €`;
};

const money = (minor: string, currency: string) => {
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(3, "0");
  return `${negative ? "-" : ""}${digits.slice(0, -2)},${digits.slice(-2)} ${currency}`;
};

export function financials(config: ReturnType<typeof ledgerConfig>, billing: BillingExportPort): TaxFinancials {
  return {
    read({ taxpayerId, rule, period, on, component }) {
      const confirmed = config.tax.filter(entry => entry.taxpayerId === taxpayerId && entry.rule === rule
        && entry.from === period.from && entry.through === period.through && entry.component === component && entry.verifiedOn <= on);
      if (confirmed.length === 1) return confirmed[0].snapshot;
      let issued = 0;
      if (config.billingProjectId) {
        const until = new Date(Date.parse(period.through) + 86_400_000).toISOString().slice(0, 10);
        issued = [...billing.readIssued({ projectId: config.billingProjectId, from: period.from, until })].length;
      }
      return { source: "Ledger", data: {}, gaps: [
        confirmed.length > 1 ? "Есть несовместимые подтверждения налоговых данных." : "Нет подтверждённых налоговых данных за период.",
        ...(issued ? [`Выставленных версий счетов за период: ${issued}. Налоговая база требует подтверждения.`] : []),
      ] };
    },
  };
}

export function registerQuarterExports(bb: BbPluginApi, actor: Actor, service: ReturnType<typeof createQuarterExport>) {
  function run<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof QuarterExportError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(quarterRpcSchemas), {
    "export.quarterReadiness": input => service.readiness(actor, input),
    "export.issueQuarter": input => run(() => service.issue(actor, input)),
    "export.listQuarters": input => service.list(actor, input),
    "export.archiveQuarter": ({ id }) => run(() => service.archive(actor, id)),
    "export.listArchivedQuarters": () => service.archived(actor),
    "export.readQuarter": ({ id, format }) => {
      const saved = service.read(actor, id);
      return saved ? { metadata: saved.metadata, contentBase64: saved[format].toString("base64") } : null;
    },
  });
}
