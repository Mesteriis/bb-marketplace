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
import { manualSales } from "../spain-tax/manual-sales.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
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
      const documents = ledgerDocuments(db, quarterContractId, from, until);
      const register = manualSales(db, () => null, (model, year, quarter) => archiveDeclarations(db)
        .some(row => row.model === model && row.year === year && row.quarter === quarter))
        .filter(sale => sale.date >= from && sale.date < until && readInvoiceCatalog(db).invoices
          .some(row => row.contractId === quarterContractId && sale.id.startsWith(`${row.id}:`)) && sale.form !== "349");
      const currencies = [...new Set([...documents.map(row => row.currency), ...register.map(row => row.currency)])];
      for (const currency of currencies) {
        const inPackage = documents.filter(row => row.currency === currency).reduce((sum, row) => sum + BigInt(row.taxableBaseMinor ?? row.minor), 0n);
        const inRegister = register.filter(row => row.currency === currency).reduce((sum, row) => sum + BigInt(row.minor), 0n);
        if (inPackage !== inRegister) {
          return `Пакет расходится с налоговым регистром: в пакете база ${money(inPackage.toString(), currency)}, в 303/349 квартала `
            + `${money(inRegister.toString(), currency)}. Подайте или пересчитайте квартал до выпуска пакета.`;
        }
      }
      return null;
    },
  };
}

/** The contract's Ledger documents dated in [from, until): issued invoices, rectifying invoices, numbered voids. */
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
  const inWindow = (day: string) => day >= from && day < until;
  const rows = [];
  for (const invoice of readInvoiceCatalog(db).invoices) {
    if (invoice.source !== "manual" || invoice.state === "draft" || invoice.contractId !== contractId) continue;
    if (inWindow(invoice.issuedOn)) {
      rows.push({ id: invoice.id, number: invoice.reference ?? invoice.number, documentOn: invoice.issuedOn, operationOn: invoice.issuedOn,
        currency: invoice.currency, minor: invoice.totalMinor, taxableBaseMinor: invoice.baseMinor ?? invoice.totalMinor,
        vatMinor: invoice.baseMinor ? (BigInt(invoice.totalMinor) - BigInt(invoice.baseMinor)).toString() : "0", tax: null, contractRate: null,
        originals: [...invoiceOriginals(db, invoice.id).map(file => ({ ...file, mediaType: "application/pdf" })), ...pdf(invoice.id)] });
    }
    const corrections = [...(invoice.rectifications ?? []).map(row => ({ id: row.id, reference: row.reference, on: row.on, amountMinor: row.amountMinor,
      lines: row.lines as readonly { index: number; minor: string }[] | null })),
      ...invoice.voided?.reference && invoice.voided.amountMinor && !invoice.voided.byRectifications
        ? [{ id: invoice.voided.id, reference: invoice.voided.reference, on: invoice.voided.on, amountMinor: invoice.voided.amountMinor, lines: null }] : []];
    for (const row of corrections) {
      if (!inWindow(row.on)) continue;
      const base = row.lines ? row.lines.reduce((sum, line) => sum + BigInt(line.minor), 0n)
        : -invoice.lines.reduce((sum, line, index) => sum + BigInt(line.minor) + (invoice.rectifications ?? []).flatMap(item => item.lines ?? [])
          .filter(item => item.index === index).reduce((part, item) => part + BigInt(item.minor), 0n), 0n);
      rows.push({ id: row.id, number: row.reference, documentOn: row.on, operationOn: row.on, currency: invoice.currency, minor: row.amountMinor,
        taxableBaseMinor: base.toString(), vatMinor: (BigInt(row.amountMinor) - base).toString(), tax: null, contractRate: null, originals: pdf(row.id) });
    }
  }
  return rows.sort((a, b) => a.documentOn.localeCompare(b.documentOn) || byNumber(a.number, b.number));
}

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
