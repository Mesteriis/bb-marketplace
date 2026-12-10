// The printed PDF of an issued invoice, a rectifying invoice and a document at an invoice (K1c): made once, when the
// record is written (or on the first print of a record written before), kept with its checksum; a print again gives the
// same file. Documents: core/invoices/print-document.ts (the contract's language); the PDF: billing/layout-pdf.ts with the embedded
// DejaVu Sans subset. A print kept before is never made again: its bytes and checksum stay.
import { lineRegime, type FormParties, type Party } from "../../../core/invoices/forms.ts";
import { attachedDocument, documentLanguageOf, documentText, invoiceDocument as invoicePrintDocument, rectificationDocument, type DocumentLanguage, type PrintDocument } from "../../../core/invoices/print-document.ts";
import { clientTreatment, territoryDecision, territoryHint, type VatClient } from "../../../core/spain-tax/clients.ts";
import { readClientTerritories } from "../spain-tax/client-territory.ts";
import { invoiceDocument, invoiceRectification, invoiceVoid, type InvoiceParties, type InvoiceView } from "../../../core/invoices/model.ts";
import { formatInvoiceNumber, parseInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { requirePrintable, UnprintableError } from "../billing/pdf.ts";
import { layoutPdf } from "../billing/layout-pdf.ts";
import { invoiceFormPdf } from "../billing/invoice-form-pdf.ts";
import { requireInter } from "../billing/inter-fonts.ts";
import { formText, invoiceForm, type FormExtra } from "../../../core/invoices/print-form.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { readInvoiceCatalog } from "./catalog.ts";
import { invoiceDocumentsTable, invoicePrintsTable, invoiceRectificationsTable, invoiceVoidsTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

export function openInvoicePrints(db: ImportDatabase, now: () => string) {
  function record(kind: "business" | "client", id: string | null) {
    if (!id) return null;
    const row = db.prepare("SELECT body FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id);
    return row ? JSON.parse(String(row.body)) as Record<string, unknown> : null;
  }
  const text = (value: unknown) => typeof value === "string" && value ? value : null;
  /** The parties as they stand in the registry now (an issue fixes them in the invoice: `snapshot`). */
  function snapshot(invoice: InvoiceView): InvoiceParties {
    const client = record("client", invoice.clientId);
    const business = record("business", text(client?.businessId));
    const party = (body: Record<string, unknown> | null): Party => ({ name: text(body?.legalName) ?? text(body?.name) ?? "—",
      taxId: text(body?.taxId), address: text(body?.address), country: text(body?.country) });
    const optional = (value: unknown) => text(value) ?? undefined;
    // The settlement account's requisites and the contract's term: printed on the invoice to the client only.
    const settlement = invoice.contractId ? db.prepare(`SELECT json_extract(body, '$.accountId') AS account FROM ledger_registry_records
      WHERE kind='settlement' AND json_extract(body, '$.contractId')=? AND json_extract(body, '$.clientId')=?`).get(invoice.contractId, invoice.clientId ?? "") : undefined;
    const owned = typeof settlement?.account === "string" && db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_owner_accounts'").get()
      ? db.prepare("SELECT requisites, json_extract(body, '$.bank') AS bank FROM ledger_owner_accounts WHERE id=?").get(settlement.account) : undefined;
    const requisites = owned?.requisites;
    const stored = typeof requisites === "string" ? JSON.parse(requisites) as { requisites?: { iban?: unknown; bic?: unknown } } : {};
    const bank = stored.requisites ?? {};
    const term = invoice.contractId ? db.prepare(`SELECT json_extract(body, '$.paymentTermDays') AS days FROM ledger_registry_records
      WHERE kind='contract' AND id=?`).get(invoice.contractId)?.days : undefined;
    const dueOn = typeof term === "number" ? new Date(Date.parse(`${invoice.issuedOn}T00:00:00Z`) + term * 86_400_000).toISOString().slice(0, 10) : undefined;
    const payment = { ...optional(bank.iban) ? { iban: optional(bank.iban) } : {}, ...optional(bank.bic) ? { bic: optional(bank.bic) } : {},
      ...dueOn ? { dueOn } : {}, ...optional(bank.iban) && optional(owned?.bank) ? { bank: optional(owned?.bank) } : {} };
    // The card's signatory signs form 2 (with the position when it signs for a company).
    const card = business?.card as { signatory?: { name: string; position?: string } } | undefined;
    const signer = card?.signatory ? [card.signatory.name, card.signatory.position].filter(Boolean).join(", ") : undefined;
    return { issuer: party(business), recipient: party(client), ...Object.keys(payment).length ? { payment } : {}, ...signer ? { signer } : {}, client: { id: invoice.clientId ?? "", name: text(client?.legalName) ?? text(client?.name) ?? "",
      ...optional(client?.country) ? { country: optional(client?.country) } : {}, ...optional(client?.taxId) ? { taxId: optional(client?.taxId) } : {},
      // A business the owner marked outside the territory of IVA (Canarias, Ceuta, Melilla) is fixed as one outside Spain (item 7
      // of the tax audit): the invoice issued now keeps that, whatever the card says later; one issued before keeps its own.
      ...optional(client?.taxKind) ? { taxKind: (territoryOf(invoice.clientId) && optional(client?.taxKind) === "es_business" ? "non_eu_business"
        : optional(client?.taxKind)) as VatClient["taxKind"] } : {} } };
  }
  /** The parties of a form: the invoice's snapshot when it has one, the registry otherwise (an invoice issued before). */
  function parties(invoice: InvoiceView): FormParties {
    const fixed = invoice.source === "manual" ? readInvoiceCatalog(db).manual.get(invoice.id)?.parties : undefined;
    if (fixed) return { issuer: fixed.issuer, recipient: fixed.recipient, treatment: clientTreatment(fixed.client).kind,
      ...fixed.payment ? { payment: fixed.payment } : {}, ...fixed.signer ? { signer: fixed.signer } : {} };
    const client = record("client", invoice.clientId);
    const business = record("business", text(client?.businessId));
    const party = (body: Record<string, unknown> | null, fallback: string): Party => ({ name: text(body?.legalName) ?? text(body?.name) ?? fallback,
      taxId: text(body?.taxId), address: text(body?.address), country: text(body?.country) });
    const treatment = clientTreatment({ id: invoice.clientId ?? "", name: "", country: text(client?.country) ?? undefined,
      taxId: text(client?.taxId) ?? undefined, taxKind: (text(client?.taxKind) ?? undefined) as VatClient["taxKind"],
      // A draft (no snapshot yet) by the owner's mark too; an issued invoice's lines carry their own rate (item 7).
      ...territoryOf(invoice.clientId) ? { territory: territoryOf(invoice.clientId)! } : {} }).kind;
    return { issuer: party(business, "—"), recipient: party(client, "—"), treatment };
  }

  /** What form 2 of an invoice prints beyond its document: the bank's name and the signer, both fixed at issue. */
  const extraOf = (forms: FormParties): FormExtra => ({ ...forms.payment?.bank ? { bank: forms.payment.bank } : {}, ...forms.signer ? { signer: forms.signer } : {} });

  /** The language of the invoice's documents: the contract's, or by the recipient's country. */
  function languageOf(invoice: InvoiceView, recipient: Party): DocumentLanguage {
    const chosen = invoice.contractId ? db.prepare("SELECT json_extract(body, '$.documentLanguage') AS language FROM ledger_registry_records WHERE kind='contract' AND id=?")
      .get(invoice.contractId)?.language : undefined;
    return documentLanguageOf(chosen === "en" || chosen === "es" ? chosen : undefined, recipient.country);
  }
  const invoicePrint = (invoice: InvoiceView, forms: FormParties) => invoicePrintDocument(invoice, forms, languageOf(invoice, forms.recipient));

  /**
   * Before an issue (its preview and the issue itself): the invoice can be printed as the law asks — the parties'
   * addresses and the issuer's NIF (RD 1619/2012 art. 6.1.d, 6.1.e), the recipient's NIF-IVA on a reverse-charge line
   * (6.1.m), a regime «по клиенту» that resolves for the recipient — and every printed character is in the font.
   */
  function requireIssuable(invoice: InvoiceView) {
    const forms = parties(invoice);
    const client = record("client", invoice.clientId);
    const business = record("business", text(client?.businessId));
    const named = (body: Record<string, unknown> | null) => text(body?.legalName) ?? text(body?.name) ?? "—";
    const missing: string[] = [];
    if (!text(business?.address)) missing.push(`адрес предпринимателя «${named(business)}» (ст. 6.1.e RD 1619/2012)`);
    if (!text(business?.taxId)) missing.push(`NIF предпринимателя «${named(business)}» (ст. 6.1.d)`);
    if (!text(client?.address)) missing.push(`адрес клиента «${named(client)}» (ст. 6.1.e)`);
    // A suplido has no regime of its own (tax audit 23): it is out of the IVA base.
    const regimes = invoice.lines.filter(line => line.compensationKind !== "suplido").map(line => lineRegime(line, forms.treatment));
    if (regimes.includes("eu_b2b") && !text(client?.taxId)) missing.push(`NIF-IVA клиента «${named(client)}» — у строки с инверсией (ст. 6.1.m)`);
    // Tax audit 19: an operation in Spain for a business or professional names the recipient's NIF (art. 6.1.d).
    if (text(client?.taxKind) === "es_business" && !text(client?.taxId)) missing.push(`NIF клиента «${named(client)}» — клиент-предприниматель в Испании (ст. 6.1.d)`);
    if (regimes.includes("unknown")) {
      missing.push(`страну или вид налогоплательщика клиента «${named(client)}» — без них режим IVA «по клиенту» не определяется`);
    }
    if (missing.length) throw new SettlementError("invalid", `Счёт нельзя выпустить — заполните в реестре: ${missing.join("; ")}.`);
    // RD 1619/2012 art. 12 (tax audit, currency): Spanish IVA in another currency is stated in euros too, at the rate of
    // LIVA art. 79.Once — Ledger has no such rate yet, so such an invoice is not issued rather than issued without it.
    if (invoice.currency !== "EUR" && regimes.includes("domestic")) {
      throw new SettlementError("invalid", "Счёт с испанским IVA не в евро: квота IVA указывается и в евро по курсу ст. 79.Once LIVA (RD 1619/2012 ст. 12), "
        + "а курса в Ledger нет — выпустите счёт в евро.");
    }
    try {
      const document = invoicePrint(invoice, forms);
      // The draft is issued with the form in force (form 2): its texts are what must print.
      requirePrintable(documentText(document));
      requireInter(formText(invoiceForm(document, invoice.currency, undefined, extraOf(forms))));
    } catch (error) {
      if (error instanceof UnprintableError) throw new SettlementError("invalid", error.message);
      throw error;
    }
  }

  /** The lines of the record's form and the file's name; null when the id names no printable record. */
  /** `form` — the printed form fixed at issue (2), or the earlier one; `currency` — the invoice's, for form 2. */
  function form(id: string): { document: PrintDocument; name: string; form?: 2; currency?: string; extra?: FormExtra } | null {
    const catalog = readInvoiceCatalog(db);
    const invoiceOf = (invoiceId: string) => {
      const found = catalog.invoices.find(row => row.id === invoiceId);
      if (!found) throw new SettlementError("not_found", "Счёт не найден.");
      return found;
    };
    const file = (number: string) => `${number.replaceAll("/", "-")}.pdf`;
    const invoice = catalog.invoices.find(row => row.id === id && row.source === "manual");
    if (invoice) {
      if (invoice.state === "draft" || !invoice.reference) throw new SettlementError("invalid", "Печатается только выпущенный счёт с номером серии.");
      const mark = db.prepare("SELECT json_extract(body, '$.printForm') AS form FROM ledger_invoices WHERE id=?").get(invoice.id.slice("manual:".length))?.form;
      const forms = parties(invoice);
      return { document: invoicePrint(invoice, forms), name: file(invoice.reference), currency: invoice.currency, extra: extraOf(forms),
        ...mark === 2 ? { form: 2 as const } : {} };
    }
    const rectification = tableExists(db, invoiceRectificationsTable) ? db.prepare(`SELECT body FROM ${invoiceRectificationsTable} WHERE id=?`).get(id) : undefined;
    if (rectification) {
      const row = invoiceRectification.parse(JSON.parse(String(rectification.body)));
      const target = invoiceOf(`manual:${row.invoiceId}`);
      const reference = formatInvoiceNumber({ ...row.number, rectification: true });
      const forms = parties(target);
      return { document: rectificationDocument(target, { reference, on: row.on, reason: row.reason, amountMinor: row.amountMinor, lines: row.lines,
        ...row.ground ? { ground: row.ground } : {}, ...row.type ? { type: row.type } : {} }, forms, languageOf(target, forms.recipient)),
        name: file(reference), currency: target.currency, extra: { ...forms.signer ? { signer: forms.signer } : {} }, ...row.printForm === 2 ? { form: 2 as const } : {} };
    }
    const voided = tableExists(db, invoiceVoidsTable) ? db.prepare(`SELECT body FROM ${invoiceVoidsTable} WHERE id=?`).get(id) : undefined;
    if (voided) {
      const row = invoiceVoid.parse(JSON.parse(String(voided.body)));
      if (!row.number || !row.amountMinor) throw new SettlementError("invalid", "Аннулирование без номера серии не печатается.");
      const target = invoiceOf(`manual:${row.invoiceId}`);
      const reference = formatInvoiceNumber({ ...row.number, rectification: true });
      const forms = parties(target);
      return { document: rectificationDocument(target, { reference, on: row.on, reason: row.reason, amountMinor: row.amountMinor, lines: null }, forms,
        languageOf(target, forms.recipient)), name: file(reference), currency: target.currency,
        extra: { ...forms.signer ? { signer: forms.signer } : {} }, ...row.printForm === 2 ? { form: 2 as const } : {} };
    }
    const document = tableExists(db, invoiceDocumentsTable) ? db.prepare(`SELECT body FROM ${invoiceDocumentsTable} WHERE id=?`).get(id) : undefined;
    if (document) {
      const row = invoiceDocument.parse(JSON.parse(String(document.body)));
      const target = invoiceOf(row.invoiceId);
      const base = target.reference ? parseInvoiceNumber(target.reference) : null;
      if (!base) throw new SettlementError("invalid", "У счёта нет номера серии.");
      const number = formatInvoiceNumber({ ...base, document: row.k });
      const forms = parties(target);
      return { document: attachedDocument(target, { number, kind: row.kind, on: row.on, content: row.content }, forms, languageOf(target, forms.recipient)),
        name: file(number) };
    }
    return null;
  }

  function stored(id: string) {
    if (!tableExists(db, invoicePrintsTable)) return null;
    const row = db.prepare(`SELECT body, pdf FROM ${invoicePrintsTable} WHERE id=?`).get(id);
    if (!row) return null;
    const body = JSON.parse(String(row.body)) as { name: string; sha256: string };
    const bytes = Buffer.from(row.pdf as Uint8Array);
    if (sha256(bytes) !== body.sha256) throw new Error("Печатная форма не прошла проверку целостности.");
    return { name: body.name, sha256: body.sha256, bytes };
  }

  /** Makes and keeps the record's PDF unless it is kept already; the same file every time after. */
  function ensure(id: string) {
    const kept = stored(id);
    if (kept) return kept;
    const made = form(id);
    if (!made) throw new SettlementError("not_found", "Документ для печати не найден.");
    let bytes: Buffer;
    try {
      bytes = made.form === 2 ? invoiceFormPdf(invoiceForm(made.document, made.currency!, undefined, made.extra)) : layoutPdf(made.document);
    } catch (error) {
      if (error instanceof UnprintableError) throw new SettlementError("invalid", error.message);
      throw error;
    }
    const body = { id, name: made.name, sha256: sha256(bytes), bytes: bytes.length, printedAt: now() };
    db.prepare(`INSERT INTO ${invoicePrintsTable} (id, body, pdf) VALUES (?, ?, ?)`).run(id, JSON.stringify(body), bytes);
    return { name: made.name, sha256: body.sha256, bytes };
  }

  /** The owner's mark of a client outside the territory of IVA (item 7); `undefined` — none. */
  const territoryOf = (clientId: string | null | undefined) => clientId ? readClientTerritories(db).get(clientId) : undefined;
  /** What the owner must confirm before the issue: an EU business without NIF-IVA billed with Spanish IVA by «по клиенту». */
  function issueWarnings(invoice: InvoiceView) {
    const client = record("client", invoice.clientId);
    const euWithout = text(client?.taxKind) === "eu_business" && !text(client?.taxId)
      || !text(client?.taxKind) && !!text(client?.country) && text(client?.country) !== "ES" && clientTreatment({ id: "", name: "",
        country: text(client?.country) ?? undefined }).kind === "domestic";
    return euWithout && invoice.lines.some(line => line.vat === "client") ? ["У клиента из ЕС нет NIF-IVA: счёт будет с испанским IVA 21 %."] : [];
  }

  /**
   * Item 7 of the tax audit (review of report C): what the issue's preview says of the territory — the decision and its
   * ground for a client the owner marked, the address's hint for one not marked. Shown, never asked to confirm.
   */
  function territoryNotes(invoice: InvoiceView) {
    if (!invoice.lines.some(line => line.vat === "client")) return [];
    const client = record("client", invoice.clientId);
    const territory = territoryOf(invoice.clientId);
    const vatClient = { country: text(client?.country) ?? undefined, taxKind: (text(client?.taxKind) ?? undefined) as VatClient["taxKind"],
      address: text(client?.address) ?? undefined, ...territory ? { territory } : {} };
    const hint = territoryHint(vatClient);
    return [...territory && vatClient.taxKind === "es_business" ? [territoryDecision(territory)] : [], ...hint ? [hint] : []];
  }

  return {
    ensure, requireIssuable, snapshot, issueWarnings, territoryNotes,
    /** Keeps the PDF when the record is printable (a series number); otherwise writes nothing. */
    keep(id: string) {
      try {
        ensure(id);
      } catch (error) {
        if (!(error instanceof SettlementError)) throw error;
      }
    },
    print(id: string) {
      const file = ensure(id);
      return { name: file.name, sha256: file.sha256, contentBase64: file.bytes.toString("base64") };
    },
  };
}
