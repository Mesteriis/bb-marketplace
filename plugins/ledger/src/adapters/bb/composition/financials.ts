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
      // K1c: Ledger invoices of the contract issued in the window (the month's calculation is one of their lines).
      const ledger = db ? readInvoiceCatalog(db).invoices.filter(row => row.source === "manual" && row.state !== "draft"
        && row.contractId === quarterContractId && row.issuedOn >= from && row.issuedOn < until) : [];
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
      for (const invoice of ledger) {
        const originals = invoiceOriginals(db!, invoice.id).map(file => ({ ...file, mediaType: "application/pdf" }));
        yield { id: invoice.id, projectId, number: invoice.reference ?? invoice.number, client: client.name, documentOn: invoice.issuedOn,
          operationOn: invoice.issuedOn, currency: invoice.currency, minor: invoice.totalMinor, taxableBaseMinor: invoice.baseMinor ?? null,
          vatMinor: invoice.baseMinor ? (BigInt(invoice.totalMinor) - BigInt(invoice.baseMinor)).toString() : null, tax: null, contractRate: null, originals };
      }
    },
  };
}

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
