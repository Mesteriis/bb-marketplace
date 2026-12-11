// Manual invoices: a draft the owner edits, issued once with a preview token, voided only by a separate voiding
// document. Issuing and voiding post the settlements register in the same transaction.
import { noteGate } from "../periods/dry.ts";
import { isDeepStrictEqual } from "node:util";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { requireIssueDay as requireSharedIssueDay, requireOperationDay } from "./issue-day.ts";
import { issueTimingWarnings } from "../../../core/invoices/issue-timing.ts";
import {
  invoiceRectification, invoiceTotal, invoiceVoid, lineVatOf, minorText, manualInvoice, rectificationTypes, retentionOf, suplidosOf, type RectificationGround, manualInvoiceFields, manualView, rectificationAmount, type InvoiceView, type ManualInvoice, type ManualInvoiceFields,
} from "../../../core/invoices/model.ts";
import { calculationTotal } from "../../../core/billing/calculation.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { openBillingStore } from "../billing/store.ts";
import { calculationClaim } from "../billing/compensations.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import { postSettlements, openSettlementTables, requireReconciled, storedMoves } from "../settlements/register.ts";
import { manualInvoiceClaim } from "./claims.ts";
import { openExpenseMarks } from "../expenses/marks.ts";
import { domesticClients, manualInvoiceId, readInvoiceCatalog } from "./catalog.ts";
import { openInvoiceSeries } from "./series.ts";
import { openInvoicePrints } from "./prints.ts";
import { invoiceFilesTable, invoiceRectificationsTable, invoicesTable, invoiceVoidsTable } from "./schema.ts";
import { formatInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { quantityRefusal } from "../../../core/invoices/line-quantity.ts";
import { rateOnIssue } from "../spain-tax/auto-rate.ts";
import { stateSources } from "../periods/state-sources.ts";

const dayText = (day: string) => day.split("-").reverse().join(".");
/** The last day of a quarter. */
const quarterEnd = (year: number, quarter: number) => new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
const moneyText = (minor: string, currency: string) => {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2)},${digits.slice(-2)} ${currency}`;
};
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

type Actor = { id: string };
const maxFileBytes = 10 * 1024 * 1024;

/** The printed form a document issued now carries (core/invoices/model.ts `printForm`): form 2 since 08.12.2026. */
const currentPrintForm = 2 as 2 | undefined;
const formMark = () => currentPrintForm ? { printForm: currentPrintForm } : {};

export function openInvoiceStore(db: ImportDatabase, now: () => string) {
  openSettlementTables(db);
  const series = openInvoiceSeries(db, now);
  const prints = openInvoicePrints(db, now);
  const read = db.prepare(`SELECT body FROM ${invoicesTable} WHERE id=?`);
  const insert = db.prepare(`INSERT INTO ${invoicesTable} (id, state, body) VALUES (?, ?, ?)`);
  // Only drafts are rewritten: the WHERE keeps an issued invoice out of reach.
  const rewrite = db.prepare(`UPDATE ${invoicesTable} SET state=?, body=? WHERE id=? AND state='draft'`);
  const readVoid = db.prepare(`SELECT body FROM ${invoiceVoidsTable} WHERE invoice_id=?`);
  const readVoidById = db.prepare(`SELECT body FROM ${invoiceVoidsTable} WHERE id=?`);
  const insertVoid = db.prepare(`INSERT INTO ${invoiceVoidsTable} (id, invoice_id, body) VALUES (?, ?, ?)`);
  const files = db.prepare(`SELECT revision, body FROM ${invoiceFilesTable} WHERE invoice_id=? ORDER BY revision`);
  const readFileRow = db.prepare(`SELECT body, pdf FROM ${invoiceFilesTable} WHERE invoice_id=? AND revision=?`);
  const insertFile = db.prepare(`INSERT INTO ${invoiceFilesTable} (invoice_id, revision, body, pdf) VALUES (?, ?, ?, ?)`);

  function find(id: string): ManualInvoice | null {
    const row = read.get(id);
    return row ? manualInvoice.parse(JSON.parse(String(row.body))) : null;
  }
  function voidOf(id: string) {
    const row = readVoid.get(id);
    return row ? invoiceVoid.parse(JSON.parse(String(row.body))) : null;
  }
  function rectificationsOf(id: string) {
    return db.prepare(`SELECT body FROM ${invoiceRectificationsTable} WHERE invoice_id=? ORDER BY rowid`).all(id)
      .map(row => invoiceRectification.parse(JSON.parse(String(row.body))));
  }
  function view(invoice: ManualInvoice): InvoiceView {
    return manualView(invoice, voidOf(invoice.id), files.all(invoice.id).length, domesticClients(db)(invoice.fields.clientId),
      series.read(invoice.fields.contractId)?.code ?? null, rectificationsOf(invoice.id));
  }

  /**
   * The issue's date: not in the future, and not before the last invoice the series numbered in the same year (the
   * numbers and the dates of a year run in one order).
   */
  function requireIssueDay(contractId: string, issuedOn: string) {
    requireSharedIssueDay(db, contractId, issuedOn, now());
  }


  /** The contract's IRPF retention rate (tax audit 24); null — not set. */
  function contractRetention(contractId: string) {
    const row = db.prepare("SELECT json_extract(body, '$.irpfRetention') AS rate FROM ledger_registry_records WHERE kind='contract' AND id=?").get(contractId);
    const rate = row?.rate;
    return rate === "15" || rate === "7" ? rate : null;
  }

  /** Whether the invoice is due later than it is issued (art. 11 RD 1619/2012): to a business or professional, or a person. */
  function timingWarnings(invoice: ManualInvoice) {
    const client = db.prepare("SELECT body FROM ledger_registry_records WHERE kind='client' AND id=?").get(invoice.fields.clientId);
    const kind = client ? (JSON.parse(String(client.body)) as { taxKind?: string }).taxKind : undefined;
    const retention = kind === "es_business" && !contractRetention(invoice.fields.contractId)
      ? ["Удержание IRPF по договору не задано: клиент-предприниматель в Испании удерживает его с гонорара (15 %, 7 % в первые годы — ст. 95 RIRPF). "
        + "Задайте ставку в карточке договора или выпустите без удержания."] : [];
    const unset = invoice.fields.lines.filter(line => line.compensation && !line.compensationKind).map(line => `Компенсация «${line.description}»: `
      + "не указано, suplido ли это (расход от имени и по поручению клиента — вне базы IVA, ст. 78.Tres.3.º LIVA) или перевыставляемая затрата "
      + "(входит в базу IVA и в доход). Пока не указано, строка идёт как затрата.");
    return [...unset, ...issueTimingWarnings({ issuedOn: invoice.fields.issuedOn, operationOn: invoice.fields.operationOn, period: invoice.fields.period,
      business: kind === undefined || kind.endsWith("_business") }), ...retention];
  }

  /** A rectification on a part: issued, not voided, lines kept ≥ 0, dated as a void (never behind a filed period). */
  function planRectification(invoice: ManualInvoice, on: string, reason: string, lines: { index: number; minor: string }[], ground?: RectificationGround) {
    if (invoice.state !== "issued") throw new SettlementError("conflict", "Исправить можно только выпущенный счёт.");
    if (voidOf(invoice.id)) throw new SettlementError("conflict", "Счёт уже аннулирован.");
    if (view(invoice).state === "void") throw new SettlementError("conflict", "Счёт уже исправлен до нуля: исправлять нечего.");
    if (on < invoice.fields.issuedOn) throw new SettlementError("invalid", "Дата исправления раньше даты счёта.");
    if (invoice.retention) {
      throw new SettlementError("invalid", "У счёта удержание IRPF: исправление на часть пока не выпускается — аннулируйте счёт и выпустите верный.");
    }
    requireVoidDay(invoice.fields.issuedOn, on, "исправления");
    if (!reason.trim()) throw new SettlementError("invalid", "Укажите причину исправления.");
    const earlier = rectificationsOf(invoice.id).flatMap(row => row.lines);
    const amount = rectificationAmount(invoice, earlier, lines, domesticClients(db)(invoice.fields.clientId));
    if (amount === null) throw new SettlementError("invalid", "Исправление больше того, что осталось в строке счёта.");
    const number = series.peekRectification(invoice.fields.contractId, Number(on.slice(0, 4)));
    const token = sha256(JSON.stringify(["invoice-rectification-v1", invoice.id, rectificationsOf(invoice.id).length, on, reason.trim(), lines, number,
      ...ground ? [ground] : []]));
    const totalAfter = (BigInt(view(invoice).totalMinor) + BigInt(amount) + rectificationsOf(invoice.id)
      .reduce((sum, row) => sum + BigInt(row.amountMinor), 0n)).toString();
    return { number, amountMinor: amount, totalAfterMinor: totalAfter, token };
  }
  function required(id: string) {
    const invoice = find(id);
    if (!invoice) throw new SettlementError("not_found", "Счёт не найден.");
    return invoice;
  }

  /**
   * A line of the month's calculation: the closed version exists, the sum is its total, and no other invoice of the
   * contract in force (Ledger or issued the earlier way) bills that month.
   */
  function requireCalculation(fields: ManualInvoiceFields, line: ManualInvoiceFields["lines"][number], self: string) {
    const { month, version } = line.calculation!;
    if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_billing_versions'").get()) {
      throw new SettlementError("not_found", "Расчёт месяца не найден.");
    }
    const saved = openBillingStore(db).version({ contractId: fields.contractId, month, version });
    if (!saved) throw new SettlementError("not_found", "Расчёт месяца не найден.");
    const total = calculationTotal(saved.calculation);
    if (total.minor !== line.minor || total.currency !== fields.currency) {
      throw new SettlementError("invalid", "Строка расчёта месяца — ровно итог расчёта в его валюте.");
    }
    const others = readInvoiceCatalog(db).invoices.filter(row => row.state === "issued" && row.contractId === fields.contractId
      && row.id !== manualInvoiceId(self));
    const billed = others.some(row => row.source === "issued" ? row.period === month
      : row.source === "manual" && row.lines.some(other => other.calculation?.month === month));
    if (billed) throw new SettlementError("conflict", `Расчёт за ${month.slice(5, 7)}.${month.slice(0, 4)} уже в другом действующем счёте.`);
  }

  /** A calculation line names the version in force: a newer version of the month means the line must be refreshed. */
  function requireCurrentCalculation(fields: ManualInvoiceFields) {
    for (const line of fields.lines) {
      if (!line.calculation) continue;
      const latest = openBillingStore(db).current({ contractId: fields.contractId, month: line.calculation.month });
      if (latest && latest.version !== line.calculation.version) {
        throw new SettlementError("conflict", `Расчёт месяца изменился: обновите строку до версии ${latest.version} `
          + `(${line.calculation.version} → ${latest.version}).`);
      }
    }
  }

  /** The registry's word on the client and contract, the year's number series and the billed expenses. */
  function validate(fields: ManualInvoiceFields, self: string) {
    const contract = db.prepare(`SELECT json_extract(body, '$.clientId') AS client FROM ledger_registry_records WHERE kind='contract' AND id=?`)
      .get(fields.contractId);
    if (!contract) throw new SettlementError("not_found", "Договор не найден.");
    if (contract.client !== fields.clientId) throw new SettlementError("invalid", "Договор не относится к выбранному клиенту.");
    const settlement = db.prepare(`SELECT json_extract(body, '$.currency') AS currency FROM ledger_registry_records
      WHERE kind='settlement' AND json_extract(body, '$.contractId')=? AND json_extract(body, '$.clientId')=?`).get(fields.contractId, fields.clientId);
    if (settlement && settlement.currency !== fields.currency) throw new SettlementError("invalid", "Валюта счёта отличается от валюты расчётов договора.");
    for (const line of fields.lines) if (line.calculation) requireCalculation(fields, line, self);
    fields.lines.forEach((line, index) => {
      const refusal = quantityRefusal(line, index, fields.currency);
      if (refusal) throw new SettlementError("invalid", refusal);
    });
    for (const line of fields.lines) {
      if (!line.compensation) continue;
      const found = db.prepare("SELECT details FROM ledger_expenses WHERE project_id=? AND id=?").get(line.compensation.projectId, line.compensation.expenseId);
      if (!found) throw new SettlementError("not_found", "Расход к компенсации не найден.");
      // The expense is this client's to compensate, in the invoice's currency, for its whole sum (K1 audit).
      const mark = openExpenseMarks(db).stored(line.compensation).compensation;
      if (mark.state !== "due" || mark.clientId !== fields.clientId) {
        throw new SettlementError("invalid", "Расход не отмечен «к компенсации» клиентом этого счёта.");
      }
      const spent = JSON.parse(String(found.details)) as { minor: string; currency: string };
      if (spent.currency !== fields.currency) {
        throw new SettlementError("invalid", `Валюта расхода (${spent.currency}) отличается от валюты счёта (${fields.currency}).`);
      }
      if (spent.minor !== line.minor) {
        throw new SettlementError("invalid", `Строка компенсации — на всю сумму расхода (${moneyText(spent.minor, spent.currency)}): частичная компенсация не поддерживается.`);
      }
      const billed = manualInvoiceClaim(db, line.compensation, self)
        || (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_billing_versions'").get()
          && calculationClaim(db, { contractId: "\u0000manual", month: "0000-00" }, line.compensation) !== "free");
      if (billed) throw new SettlementError("conflict", "Расход уже включён в другой расчёт или счёт.");
    }
  }

  // The token covers what the preview showed, including the IVA the client's type gives.
  const issueToken = (invoice: ManualInvoice) => sha256(JSON.stringify(["invoice-issue-v2", invoice.id, invoice.revision, invoice.fields,
    lineVatOf(invoice, domesticClients(db)(invoice.fields.clientId))]));
  // The void's token covers what its preview showed: the rectifications in force and the sum it takes back (tech audit 12).
  const voidToken = (invoice: ManualInvoice, on: string, reason: string) =>
    sha256(JSON.stringify(["invoice-void-v2", invoice.id, invoice.revision, on, reason.trim(), rectificationsOf(invoice.id).map(row => row.id)]));

  /** Payments, fees and offsets still standing on the invoice: a voided invoice must have none. */
  function standingPayments(id: string) {
    return storedMoves(db, { invoiceId: manualInvoiceId(id) }).filter(move => move.kind === "payment" || move.kind === "fee" || move.kind === "offset")
      .reduce((sum, move) => sum + BigInt(move.minor), 0n);
  }

  /**
   * A void never changes a period behind it: it is dated today or later, and after the last filed quarter (303 or 349
   * in the AEAT archive) that holds the invoice's date or comes after it — the filed one is corrected in the void's.
   */
  function requireVoidDay(issuedOn: string, on: string, what: "аннулирования" | "исправления" = "аннулирования") {
    const today = ledgerDay(now());
    if (on < today) throw new SettlementError("invalid", `Дата ${what} раньше сегодняшнего дня (${dayText(today)}): прошедший период задним числом не меняется.`);
    // A correction counts from its own date: one dated later would take the debt off before it (K1 audit).
    if (on > today) throw new SettlementError("invalid", `Дата ${what} позже сегодняшней (${dayText(today)}).`);
    // K3d-7: «подано» as «Периоды» read it (stateSources: recorded filings and the archive's provisional lists), not the archive apart.
    const filed = stateSources(db).filings.filter(row => (row.model === "303" || row.model === "349") && row.quarter !== null)
      .map(row => ({ ...row, end: quarterEnd(row.year, row.quarter!) })).filter(row => row.end >= issuedOn)
      .sort((a, b) => a.end.localeCompare(b.end) || a.model.localeCompare(b.model));
    const last = filed.at(-1);
    if (!last || on > last.end) return;
    const models = [...new Set(filed.filter(row => row.end === last.end).map(row => row.model))].join(" и ");
    throw new SettlementError("invalid", `${["I", "II", "III", "IV"][last.quarter! - 1]} квартал ${last.year} подан (${models}): аннулирование — `
      + `датой не раньше ${dayText(nextDay(last.end))}, правкой в квартале аннулирования.`);
  }

  function planVoid(invoice: ManualInvoice, on: string) {
    if (invoice.state !== "issued") throw new SettlementError("conflict", "Аннулировать можно только выпущенный счёт.");
    if (voidOf(invoice.id)) throw new SettlementError("conflict", "Счёт уже аннулирован.");
    if (view(invoice).state === "void") throw new SettlementError("conflict", "Счёт уже исправлен до нуля: аннулировать нечего.");
    if (on < invoice.fields.issuedOn) throw new SettlementError("invalid", "Дата аннулирования раньше даты счёта.");
    requireVoidDay(invoice.fields.issuedOn, on);
    if (standingPayments(invoice.id) !== 0n) throw new SettlementError("conflict", "Счёт оплачен: сначала отвяжите оплату.");
  }

  return {
    find, view, voidOf, series, prints,
    get(id: string) {
      const invoice = find(id);
      return invoice && view(invoice);
    },
    createDraft(actor: Actor, requestId: string, input: ManualInvoiceFields) {
      const fields = manualInvoiceFields.parse(input);
      return registryTransaction(db, () => {
        const existing = find(requestId);
        if (existing) {
          if (existing.revision === 1 && isDeepStrictEqual(existing.fields, fields)) return view(existing);
          throw new SettlementError("conflict", "Этот запрос уже создал другой счёт.");
        }
        validate(fields, requestId);
        const invoice = manualInvoice.parse({ id: requestId, state: "draft", revision: 1, fields, createdAt: now(), createdBy: actor.id,
          issuedAt: null, issuedBy: null });
        insert.run(invoice.id, invoice.state, JSON.stringify(invoice));
        return view(invoice);
      });
    },
    /** «Выставить счёт из месяца»: a draft with one line of the closed month's calculation; the owner adds lines before issue. */
    draftFromMonth(actor: Actor, requestId: string, contractId: string, month: string, version?: number) {
      const existing = find(requestId);
      if (existing) {
        // The same request id is the same command: a draft of this contract's month, or a conflict (tech audit 12).
        const line = existing.fields.lines.find(row => row.calculation)?.calculation;
        if (existing.fields.contractId === contractId && line?.month === month && (version === undefined || line.version === version)) return view(existing);
        throw new SettlementError("conflict", "Этот запрос уже создал другой черновик.");
      }
      if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_billing_versions'").get()) {
        throw new SettlementError("not_found", "Месяц не закрыт: расчёта нет.");
      }
      const billing = openBillingStore(db);
      const saved = version === undefined ? billing.current({ contractId, month }) : billing.version({ contractId, month, version });
      if (!saved) throw new SettlementError("not_found", "Месяц не закрыт: расчёта нет.");
      const client = db.prepare(`SELECT json_extract(body, '$.clientId') AS client FROM ledger_registry_records WHERE kind='contract' AND id=?`)
        .get(contractId)?.client;
      if (typeof client !== "string") throw new SettlementError("not_found", "Договор не найден.");
      const total = calculationTotal(saved.calculation);
      const fields = manualInvoiceFields.parse({ clientId: client, contractId, issuedOn: ledgerDay(now()), period: month, currency: total.currency,
        note: "", lines: [{ kind: "calculation", description: `Расчёт за ${month.slice(5, 7)}.${month.slice(0, 4)}`, minor: total.minor,
          vat: "client", calculation: { month, version: saved.version } }] });
      return this.createDraft(actor, requestId, fields);
    },
    /** Brings a draft's calculation lines to the versions in force: their sums become the calculations' totals. */
    refreshCalculation(id: string) {
      const invoice = required(id);
      if (invoice.state !== "draft") throw new SettlementError("conflict", "Выпущенный счёт не меняется.");
      const billing = openBillingStore(db);
      const { number: _typed, ...fields } = invoice.fields;
      const lines = fields.lines.map(line => {
        if (!line.calculation) return line;
        const latest = billing.current({ contractId: fields.contractId, month: line.calculation.month });
        if (!latest) return line;
        return { ...line, minor: calculationTotal(latest.calculation).minor, calculation: { month: line.calculation.month, version: latest.version } };
      });
      return this.updateDraft(id, invoice.revision, manualInvoiceFields.parse({ ...fields, lines }));
    },
    updateDraft(id: string, expectedRevision: number, input: ManualInvoiceFields) {
      const fields = manualInvoiceFields.parse(input);
      return registryTransaction(db, () => {
        const invoice = required(id);
        if (invoice.state !== "draft") throw new SettlementError("conflict", "Выпущенный счёт не меняется.");
        if (invoice.revision === expectedRevision + 1 && isDeepStrictEqual(invoice.fields, fields)) return view(invoice);
        if (invoice.revision !== expectedRevision) throw new SettlementError("conflict", "Черновик изменился: откройте его снова.");
        validate(fields, id);
        const next = manualInvoice.parse({ ...invoice, revision: invoice.revision + 1, fields });
        rewrite.run(next.state, JSON.stringify(next), id);
        return view(next);
      });
    },
    previewIssue(id: string) {
      const invoice = required(id);
      if (invoice.state !== "draft") throw new SettlementError("conflict", "Счёт уже выпущен.");
      validate(invoice.fields, id);
      requireCurrentCalculation(invoice.fields);
      prints.requireIssuable(view(invoice));
      requireOperationDay(db, invoice.fields.operationOn);
      return { invoice: view(invoice), token: issueToken(invoice), warnings: [...prints.issueWarnings(view(invoice)), ...prints.territoryNotes(view(invoice)), ...timingWarnings(invoice)] };
    },
    issue(actor: Actor, id: string, token: string, acceptSpanishVat = false) {
      return registryTransaction(db, () => {
        const invoice = required(id);
        if (issueToken(invoice) !== token) throw new SettlementError("conflict", "Предпросмотр выпуска устарел: посмотрите его снова.");
        if (invoice.state === "issued") return view(invoice);
        requireReconciled(db, { clientId: invoice.fields.clientId, contractId: invoice.fields.contractId }, now());
        validate(invoice.fields, id);
        requireCurrentCalculation(invoice.fields);
        prints.requireIssuable(view(invoice));
        const warning = prints.issueWarnings(view(invoice))[0];
        if (warning && !acceptSpanishVat) throw new SettlementError("conflict", `${warning} Подтвердите этот выбор при выпуске.`);
        // The number is given here, in the issue's transaction, from the series' counter: a draft takes none.
        const year = Number(invoice.fields.issuedOn.slice(0, 4));
        requireIssueDay(invoice.fields.contractId, invoice.fields.issuedOn);
        requireOperationDay(db, invoice.fields.operationOn);
        // K3c-1, dry mode: a quarter closed without filing or a closed year is no refusal yet — the line says K3c's.
        noteGate(db, "invoice.issue", `invoice:${manualInvoiceId(id)}`, [invoice.fields.issuedOn, invoice.fields.operationOn]);
        const number = series.take(invoice.fields.contractId, year);
        // The IVA of each line is fixed now: a later change of the client's type does not touch an issued invoice.
        // The parties are fixed now too (K1 audit): the forms and the IVA quarters read them, never the registry later.
        const rate = contractRetention(invoice.fields.contractId);
        const issued = manualInvoice.parse({ ...invoice, state: "issued", issuedAt: now(), issuedBy: actor.id, number, type: "F1", ...formMark(),
          vat: lineVatOf(invoice, domesticClients(db)(invoice.fields.clientId)), parties: prints.snapshot(view(invoice)),
          ...rate ? { retention: { rate, minor: retentionOf((BigInt(invoiceTotal(invoice.fields.lines)) - suplidosOf(invoice.fields.lines)).toString(), rate) } } : {} });
        rewrite.run(issued.state, JSON.stringify(issued), id);
        postSettlements(db, now());
        // K1c: the printed invoice is made now, in the issue's transaction: if it cannot be made, nothing is issued.
        prints.ensure(manualInvoiceId(id));
        // Small slice 15: an invoice in another currency takes the ECB's official rate by itself (from the history at
        // hand), or is marked «ждёт официального курса» — in the issue's transaction.
        if (issued.fields.currency !== "EUR") rateOnIssue(db, manualInvoiceId(id), ledgerDay(now()));
        return view(issued);
      });
    },
    previewVoid(id: string, on: string, reason: string) {
      const invoice = required(id);
      planVoid(invoice, on);
      return { invoice: view(invoice), token: voidToken(invoice, on, reason) };
    },
    void(actor: Actor, requestId: string, id: string, on: string, reason: string, token: string) {
      return registryTransaction(db, () => {
        const invoice = required(id);
        const done = readVoidById.get(requestId);
        if (done) {
          const saved = invoiceVoid.parse(JSON.parse(String(done.body)));
          if (saved.invoiceId === id && saved.on === on && saved.reason === reason.trim()) return view(invoice);
          throw new SettlementError("conflict", "Этот запрос уже аннулировал другой счёт.");
        }
        requireReconciled(db, { clientId: invoice.fields.clientId, contractId: invoice.fields.contractId }, now());
        if (voidToken(invoice, on, reason) !== token) throw new SettlementError("conflict", "Предпросмотр аннулирования устарел.");
        planVoid(invoice, on);
        // The void is a rectifying invoice of the contract's R series: the whole total back, pointing at the invoice.
        const number = series.read(invoice.fields.contractId) ? series.takeRectification(invoice.fields.contractId, Number(on.slice(0, 4))) : undefined;
        const record = invoiceVoid.parse({ id: requestId, invoiceId: id, on, reason: reason.trim(), recordedAt: now(), recordedBy: actor.id, ...formMark(),
          ...number ? { number, amountMinor: minorText(-(BigInt(view(invoice).totalMinor) + rectificationsOf(invoice.id)
            .reduce((sum, row) => sum + BigInt(row.amountMinor), 0n))) } : {} });
        insertVoid.run(record.id, record.invoiceId, JSON.stringify(record));
        postSettlements(db, now());
        if (record.number) prints.keep(record.id);
        return view(invoice);
      });
    },
    previewRectify(id: string, on: string, reason: string, lines: { index: number; minor: string }[], ground?: RectificationGround) {
      const invoice = required(id);
      const plan = planRectification(invoice, on, reason, lines, ground);
      return { reference: formatInvoiceNumber({ ...plan.number, rectification: true }), amountMinor: plan.amountMinor,
        totalAfterMinor: plan.totalAfterMinor, token: plan.token };
    },
    /** A rectifying invoice on a part (K1c): its own record and R number; the register lowers the debt in the same transaction. */
    rectify(actor: Actor, requestId: string, id: string, on: string, reason: string, lines: { index: number; minor: string }[], token: string,
      ground?: RectificationGround) {
      return registryTransaction(db, () => {
        const done = db.prepare(`SELECT body FROM ${invoiceRectificationsTable} WHERE id=?`).get(requestId);
        if (done) {
          const saved = invoiceRectification.parse(JSON.parse(String(done.body)));
          if (saved.invoiceId === id && saved.on === on && saved.reason === reason.trim() && isDeepStrictEqual(saved.lines, lines)
            && saved.ground === ground) return view(required(id));
          throw new SettlementError("conflict", "Этот запрос уже исправил другой счёт.");
        }
        const invoice = required(id);
        requireReconciled(db, { clientId: invoice.fields.clientId, contractId: invoice.fields.contractId }, now());
        const plan = planRectification(invoice, on, reason, lines, ground);
        if (plan.token !== token) throw new SettlementError("conflict", "Предпросмотр исправления устарел: посмотрите его снова.");
        const number = series.takeRectification(invoice.fields.contractId, Number(on.slice(0, 4)));
        const record = invoiceRectification.parse({ id: requestId, invoiceId: id, on, reason: reason.trim(), number, lines,
          amountMinor: plan.amountMinor, recordedAt: now(), recordedBy: actor.id, method: "differences", ...formMark(),
          ...ground ? { ground, type: rectificationTypes[ground] } : {} });
        db.prepare(`INSERT INTO ${invoiceRectificationsTable} (id, invoice_id, body) VALUES (?, ?, ?)`).run(record.id, id, JSON.stringify(record));
        postSettlements(db, now());
        prints.keep(record.id);
        return view(invoice);
      });
    },
    /** An original PDF: a new revision; the same file again is the same revision. It never changes the invoice. */
    attachFile(actor: Actor, id: string, name: string, bytes: Uint8Array) {
      if (!bytes.length || bytes.length > maxFileBytes) throw new SettlementError("invalid", "Файл пустой или больше 10 МБ.");
      if (!Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from("%PDF-"))) throw new SettlementError("invalid", "Нужен PDF.");
      return registryTransaction(db, () => {
        const invoice = required(id);
        const sha = sha256(bytes);
        const history = files.all(id).map(row => JSON.parse(String(row.body)) as { revision: number; sha256: string; name: string });
        if (!history.some(row => row.sha256 === sha && row.name === name.trim())) {
          const revision = (history.at(-1)?.revision ?? 0) + 1;
          insertFile.run(id, revision, JSON.stringify({ revision, name: name.trim(), sha256: sha, bytes: bytes.length,
            recordedAt: now(), recordedBy: actor.id }), bytes);
        }
        return view(invoice);
      });
    },
    readFile(id: string, revision: number) {
      const row = readFileRow.get(id, revision);
      if (!row) throw new SettlementError("not_found", "Файл счёта не найден.");
      const body = JSON.parse(String(row.body)) as { name: string; sha256: string };
      if (!(row.pdf instanceof Uint8Array) || sha256(row.pdf) !== body.sha256) throw new SettlementError("conflict", "Файл счёта не прошёл проверку целостности.");
      return { name: body.name, contentBase64: Buffer.from(row.pdf).toString("base64"), sha256: body.sha256 };
    },
  };
}
