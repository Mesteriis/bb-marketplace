import { createHash } from "node:crypto";
import { noteZoneChange } from "../periods/dry-zone.ts";
import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import {
  conversionCurrencyMessage, RegistryError, employmentUpload, jiraInstanceName, registryRecord, requireAccess, settlement, validateRatePeriod,
  type Actor, type EmploymentDocument, type EmploymentUpload, type JournalEntry, type Rate, type RecordInput, type RecordKind, type RegistryRecord, type Settlement,
  type updateInput,
} from "../../../core/registry/model.ts";
import { isTimeZone } from "../../../core/time/time-zone.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "./migration.ts";
import { freeTextFields } from "../../../core/privacy/personal-fields.ts";
import { journalFieldsDdl, journalFieldsTable, registryJournalBodies } from "./journal-privacy.ts";

type Page = { after?: number; limit?: number };
type SettlementRecord = Extract<RegistryRecord, { kind: "settlement" }>;
const digest = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");
const decode = (body: unknown) => registryRecord.parse(JSON.parse(String(body)));

/** A check of a record's organisation card at its write, after the access check (routes.ts: the links to accounts). */
export type CardCheck = (record: RegistryRecord, before: RegistryRecord | null) => void;

export function createRegistryStore(db: ImportDatabase, checkCard: CardCheck = () => {}) {
  /** The personal fields an entry changed (their values are not kept). */
  function personalChanges(sequence: number) {
    const exists = db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='${journalFieldsTable}'`).get();
    const row = exists ? db.prepare(`SELECT fields FROM ${journalFieldsTable} WHERE sequence=?`).get(sequence) : undefined;
    return row ? { changedPersonal: JSON.parse(String(row.fields)) as string[] } : {};
  }

  function find(kind: RecordKind, id: string) {
    const row = db.prepare("SELECT body FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id);
    return row && decode(row.body);
  }

  /**
   * A journal entry as the owner reads it: the free text the journal does not keep (a name, a reference) taken from the
   * current record, when there is one — never written back.
   */
  function named(kind: RecordKind, id: string, after: RegistryRecord): RegistryRecord {
    const fields: readonly string[] = (freeTextFields as Record<string, readonly string[]>)[kind] ?? [];
    const current = fields.length ? find(kind, id) as Record<string, unknown> | undefined : undefined;
    if (!current) return after;
    const own: Record<string, unknown> = { ...after };
    for (const field of fields) if (field in current) own[field] = current[field];
    return own as RegistryRecord;
  }

  function requireRecord<K extends RecordKind>(kind: K, id: string): Extract<RegistryRecord, { kind: K }> {
    const record = find(kind, id);
    if (!record) throw new RegistryError("not_found", "Связанная запись реестра не найдена.");
    if (record.kind !== kind) throw new Error("Повреждён тип записи реестра.");
    return record as Extract<RegistryRecord, { kind: K }>;
  }

  /** Every contract an account settles: one, or several of the autónomo's (slice 2b of fx income), in the order bound. */
  function settlementsOnAccount(accountId: string): SettlementRecord[] {
    return db.prepare(`SELECT body FROM ledger_registry_records WHERE kind='settlement'
      AND json_extract(body, '$.accountId')=? ORDER BY sequence`).all(accountId).map(row => {
      const record = decode(row.body);
      if (record.kind !== "settlement") throw new Error("Повреждён тип расчётной настройки.");
      return record;
    });
  }

  function findSettlementByAccount(accountId: string): SettlementRecord | null {
    const rows = settlementsOnAccount(accountId);
    if (rows.length > 1) throw new RegistryError("conflict", "Расчётный счёт обслуживает несколько договоров: договор выбирают при привязке поступления.");
    return rows[0] ?? null;
  }

  function settlementValue({ clientId, contractId, contour, currency, accountId }: SettlementRecord): Settlement {
    return { clientId, contractId, contour, currency, accountId };
  }

  function lastSettlementForAccount(accountId: string): SettlementRecord | null {
    const row = db.prepare(`SELECT CASE WHEN json_extract(after_body, '$.accountId')=?
        THEN after_body ELSE before_body END AS body
      FROM ledger_registry_journal WHERE kind='settlement' AND action='setSettlement'
        AND (json_extract(after_body, '$.accountId')=? OR json_extract(before_body, '$.accountId')=?)
      ORDER BY sequence DESC LIMIT 1`).get(accountId, accountId, accountId);
    const record = row && decode(row.body);
    return record?.kind === "settlement" ? record : null;
  }

  function protectBankHistory(value: Settlement, current: SettlementRecord | null) {
    // Older profiles may not have initialized reconciliation yet.
    const bankTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='ledger_bank_operations' AND type='table'").get();
    if (!bankTable || !db.prepare("SELECT 1 FROM ledger_bank_operations WHERE account=? LIMIT 1").get(value.accountId)) return;
    const prior = current ?? lastSettlementForAccount(value.accountId);
    if (!prior || prior.clientId !== value.clientId || prior.contractId !== value.contractId || prior.contour !== value.contour) {
      throw new RegistryError("conflict", "Счёт с банковскими операциями можно привязать только к прежнему клиенту, договору и контуру.");
    }
    if (prior.currency !== value.currency) {
      throw new RegistryError("conflict", "Валюта счёта с банковскими операциями сохраняется. Для расчётов в другой валюте используйте отдельный договор и счёт.");
    }
  }

  /** Who changed what: the records without their personal values; the names of the personal fields changed apart. */
  function journal(actor: Actor, action: JournalEntry["action"], after: RegistryRecord, before: RegistryRecord | null) {
    const kept = registryJournalBodies(after.kind, before, after);
    db.prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(actor.id, new Date().toISOString(), after.kind, after.id, action,
      kept.before === null ? null : JSON.stringify(kept.before), JSON.stringify(kept.after));
    if (kept.changed.length) {
      // The table comes with the start-up migration; a store used before it (or without it) still keeps the names.
      db.exec(journalFieldsDdl);
      db.prepare(`INSERT INTO ${journalFieldsTable} (sequence, fields) SELECT max(sequence), ? FROM ledger_registry_journal`).run(JSON.stringify(kept.changed));
    }
  }

  function findRate(contractId: string, projectId: string, startsOn: string, endsBefore: string | null) {
    const row = db.prepare(`SELECT body FROM ledger_registry_records WHERE kind='rate'
      AND json_extract(body, '$.contractId')=? AND json_extract(body, '$.projectId')=?
      AND json_extract(body, '$.startsOn') IS NOT NULL
      AND (? IS NULL OR json_extract(body, '$.startsOn') < ?)
      AND (json_extract(body, '$.endsBefore') IS NULL OR json_extract(body, '$.endsBefore') > ?)
      LIMIT 1`).get(contractId, projectId, endsBefore, endsBefore, startsOn);
    return row ? decode(row.body) as Rate : null;
  }

  function validateConversion(contract: Extract<RegistryRecord, { kind: "contract" }>, binding: Settlement) {
    if (binding.contour === "autonomo" && contract.conversion?.kind === "cbr_surcharge" && binding.currency !== "EUR") {
      throw new RegistryError("invalid", conversionCurrencyMessage);
    }
  }

  function validateRecord(input: RecordInput, before?: RegistryRecord) {
    switch (input.kind) {
      case "business":
        if (input.timeZone !== undefined &&
            !(before?.kind === "business" && input.timeZone === before.timeZone) &&
            !isTimeZone(input.timeZone)) {
          throw new RegistryError("invalid", "Укажите допустимый часовой пояс.");
        }
        break;
      case "client":
        requireRecord("business", input.businessId);
        break;
      case "project": {
        requireRecord("client", input.clientId);
        if (input.jiraInstance !== undefined && !(before?.kind === "project" && before.jiraInstance === input.jiraInstance)) {
          const name = jiraInstanceName.safeParse(input.jiraInstance);
          if (!name.success) throw new RegistryError("invalid", name.error.issues[0]!.message);
        }
        if (input.jiraInstance === undefined || input.jiraProjectKey === undefined) break;
        const connection = db.prepare(`SELECT 1 FROM ledger_registry_records WHERE kind='jiraConnection'
          AND json_extract(body, '$.instance')=? AND json_extract(body, '$.clientId')<>? LIMIT 1`)
          .get(input.jiraInstance, input.clientId);
        if (connection) throw new RegistryError("invalid", "Проект может ссылаться только на подключение Jira своего клиента.");
        const duplicate = db.prepare(`SELECT 1 FROM ledger_registry_records WHERE kind='project'
          AND id<>? AND json_extract(body, '$.jiraInstance')=? AND json_extract(body, '$.jiraProjectKey')=?`)
          .get(input.id, input.jiraInstance, input.jiraProjectKey);
        if (duplicate) throw new RegistryError("conflict", "Этот проект Jira уже связан с реестром.");
        break;
      }
      case "jiraConnection": {
        requireRecord("client", input.clientId);
        if (!before) {
          const name = jiraInstanceName.safeParse(input.instance);
          if (!name.success) throw new RegistryError("invalid", name.error.issues[0]!.message);
        }
        if (before?.kind === "jiraConnection" && before.instance !== input.instance) {
          throw new RegistryError("invalid", "Имя инстанса подключения не меняется.");
        }
        const taken = db.prepare(`SELECT 1 FROM ledger_registry_records WHERE kind='jiraConnection'
          AND id<>? AND json_extract(body, '$.instance')=? LIMIT 1`).get(input.id, input.instance);
        if (taken) throw new RegistryError("conflict", "Имя инстанса уже занято другим подключением Jira.");
        const foreign = db.prepare(`SELECT 1 FROM ledger_registry_records WHERE kind='project'
          AND json_extract(body, '$.jiraInstance')=? AND json_extract(body, '$.clientId')<>? LIMIT 1`)
          .get(input.instance, input.clientId);
        if (foreign) throw new RegistryError("conflict", "Инстанс уже используется проектами другого клиента.");
        break;
      }
      case "contract": {
        requireRecord("client", input.clientId);
        const binding = find("settlement", input.id);
        if (binding?.kind === "settlement") validateConversion(input, binding);
        if (input.importedArchive === undefined) break;
        const duplicate = db.prepare(`SELECT 1 FROM ledger_registry_records WHERE kind='contract'
          AND id<>? AND json_extract(body, '$.importedArchive')=?`).get(input.id, input.importedArchive);
        if (duplicate) throw new RegistryError("conflict", "Архив импорта уже связан с другим договором.");
        break;
      }
      case "contractVersion": {
        requireRecord("contract", input.contractId);
        const previous = db.prepare(`SELECT body FROM ledger_registry_records WHERE kind='contractVersion'
          AND json_extract(body, '$.contractId')=? ORDER BY json_extract(body, '$.version') DESC LIMIT 1`).get(input.contractId);
        const latest = previous && decode(previous.body);
        const version = latest?.kind === "contractVersion" ? latest : null;
        if (input.version !== (version?.version ?? 0) + 1 || (version && input.startsOn < version.startsOn)) {
          throw new RegistryError("conflict", "Нужна следующая версия договора с согласованной датой начала.");
        }
        break;
      }
      case "rate": {
        const contract = requireRecord("contract", input.contractId);
        const project = requireRecord("project", input.projectId);
        if (contract.clientId !== project.clientId) throw new RegistryError("invalid", "Проект и договор относятся к разным клиентам.");
        validateRatePeriod(input);
        if (input.startsOn && findRate(input.contractId, input.projectId, input.startsOn, input.endsBefore)) {
          throw new RegistryError("conflict", "Периоды ставок проекта пересекаются.");
        }
        break;
      }
      case "signedFile":
        requireRecord("contractVersion", input.versionId);
        break;
    }
  }

  function requireEmploymentContract({ clientId, contractId }: Pick<Settlement, "clientId" | "contractId">) {
    const contract = requireRecord("contract", contractId);
    if (contract.clientId !== clientId) throw new RegistryError("invalid", "Договор относится к другому клиенту.");
    requireRecord("client", clientId);
    const setting = find("settlement", contractId);
    if (setting?.kind !== "settlement" || setting.contractId !== contractId ||
      setting.clientId !== clientId || setting.contour !== "employment") {
      throw new RegistryError("forbidden", "Для договора не настроен трудовой контур.");
    }
  }

  function saveFile<T extends { id: string; contentBase64: string }>(input: T) {
    const { contentBase64, ...metadata } = input;
    const content = Buffer.from(contentBase64, "base64");
    if (db.prepare("SELECT 1 FROM ledger_registry_files WHERE id=?").get(input.id)) {
      throw new RegistryError("conflict", "Оригинал с таким идентификатором уже существует.");
    }
    db.prepare("INSERT INTO ledger_registry_files (id, content) VALUES (?, ?)").run(input.id, content);
    return { ...metadata, sha256: digest(content), bytes: content.length };
  }

  function readFile(metadata: { id: string; bytes: number; sha256: string }) {
    const row = db.prepare("SELECT content FROM ledger_registry_files WHERE id=?").get(metadata.id);
    if (!(row?.content instanceof Uint8Array) || row.content.length !== metadata.bytes || digest(row.content) !== metadata.sha256) {
      throw new Error("Оригинал не прошёл проверку целостности.");
    }
    return { contentBase64: Buffer.from(row.content).toString("base64") };
  }

  function insert(author: Actor, record: RegistryRecord) {
    db.prepare("INSERT INTO ledger_registry_records (kind, id, body) VALUES (?, ?, ?)")
      .run(record.kind, record.id, JSON.stringify(record));
    journal(author, "add", record, null);
  }

  function pageRows<T>(rows: Record<string, unknown>[], limit: number, map: (row: Record<string, unknown>) => T) {
    const page = rows.slice(0, limit);
    return { items: page.map(map), next: rows.length > limit ? Number(page.at(-1)?.sequence) : null };
  }

  return {
    add(actor: Actor | null, input: RecordInput) {
      const author = requireAccess(actor, input.kind, true);
      return registryTransaction(db, () => {
        if (find(input.kind, input.id)) throw new RegistryError("conflict", "Запись с таким идентификатором уже существует.");
        validateRecord(input);
        checkCard(input as RegistryRecord, null);
        const record = input.kind === "signedFile" ? saveFile(input) : input;
        insert(author, record);
        return record;
      });
    },
    update(actor: Actor | null, input: z.infer<typeof updateInput>, expected?: z.infer<typeof updateInput>): RegistryRecord {
      const author = requireAccess(actor, input.kind, true);
      return registryTransaction(db, () => {
        const before = requireRecord(input.kind, input.id);
        if (expected !== undefined && !isDeepStrictEqual(before, expected)) {
          throw new RegistryError("conflict", "Запись изменилась. Обновите данные и повторите.");
        }
        if ((input.kind === "client" && before.kind === "client" && input.businessId !== before.businessId)
          || ("clientId" in input && "clientId" in before && input.clientId !== before.clientId)) {
          throw new RegistryError("invalid", "Нельзя менять родительскую запись реестра.");
        }
        validateRecord(input, before);
        checkCard(input as RegistryRecord, before);
        // The same record again changes nothing and writes no journal entry (the card's save is idempotent).
        if (isDeepStrictEqual(before, input)) return before;
        db.prepare("UPDATE ledger_registry_records SET body=? WHERE kind=? AND id=?")
          .run(JSON.stringify(input), input.kind, input.id);
        journal(author, "update", input, before);
        // K3c-1, dry mode: a business's new zone moves recorded moments between months (Ledger's default zone without one).
        if (input.kind === "business" && before.kind === "business") {
          const zone = (record: { timeZone?: string }) => record.timeZone ?? "Europe/Moscow";
          noteZoneChange(db, `business:${input.id}`, zone(before as { timeZone?: string }), zone(input as { timeZone?: string }));
        }
        return input;
      });
    },
    /** One business or client, for its organisation card. */
    card(actor: Actor | null, kind: "business" | "client", id: string) {
      requireAccess(actor, kind);
      return requireRecord(kind, id);
    },
    closeRate(actor: Actor | null, input: { id: string; endsBefore: string }) {
      const author = requireAccess(actor, "rate", true);
      return registryTransaction(db, () => {
        const before = requireRecord("rate", input.id);
        if (before.endsBefore) throw new RegistryError("conflict", "Период ставки уже закрыт.");
        const after = { ...before, endsBefore: input.endsBefore };
        validateRatePeriod(after);
        db.prepare("UPDATE ledger_registry_records SET body=? WHERE kind='rate' AND id=?")
          .run(JSON.stringify(after), input.id);
        journal(author, "closeRate", after, before);
        return after;
      });
    },
    contract(actor: Actor, contractId: string) {
      requireAccess(actor, "contract");
      const record = find("contract", contractId);
      return record?.kind === "contract" ? record : null;
    },
    contractVersionOn(actor: Actor, contractId: string, on: string) {
      requireAccess(actor, "contractVersion");
      const row = db.prepare(`SELECT body FROM ledger_registry_records WHERE kind='contractVersion'
        AND json_extract(body, '$.contractId')=? AND json_extract(body, '$.startsOn')<=?
        ORDER BY json_extract(body, '$.version') DESC LIMIT 1`).get(contractId, on);
      const record = row && decode(row.body);
      return record?.kind === "contractVersion" ? record : null;
    },
    rateOn(actor: Actor | null, input: { contractId: string; projectId: string; on: string }) {
      requireAccess(actor, "rate");
      // The next calendar day is unnecessary: for one date the start boundary is inclusive.
      const row = db.prepare(`SELECT body FROM ledger_registry_records WHERE kind='rate'
        AND json_extract(body, '$.contractId')=? AND json_extract(body, '$.projectId')=?
        AND json_extract(body, '$.startsOn') <= ?
        AND (json_extract(body, '$.endsBefore') IS NULL OR json_extract(body, '$.endsBefore') > ?)
        LIMIT 1`).get(input.contractId, input.projectId, input.on, input.on);
      return row ? decode(row.body) as Rate : null;
    },
    setSettlement(actor: Actor | null, input: Settlement): Settlement {
      const author = requireAccess(actor, "settlement", true);
      const value = settlement.parse(input);
      return registryTransaction(db, () => {
        const contract = requireRecord("contract", value.contractId);
        if (contract.clientId !== value.clientId) {
          throw new RegistryError("invalid", "Договор относится к другому клиенту.");
        }
        validateConversion(contract, value);
        // One account settles one contract — or several of the autónomo's: the owner's one business account (slice 2b).
        const bound = settlementsOnAccount(value.accountId);
        const account = bound.find(row => row.id === contract.id) ?? null;
        const others = bound.filter(row => row.id !== contract.id);
        if (others.length && (value.contour !== "autonomo" || others.some(row => row.contour !== "autonomo"))) {
          throw new RegistryError("conflict", "Расчётный счёт уже связан с другим договором.");
        }
        const before = find("settlement", contract.id);
        const after: SettlementRecord = { kind: "settlement", id: contract.id, ...value };
        if (before?.kind === "settlement" && before.clientId === value.clientId &&
          before.contractId === value.contractId && before.contour === value.contour &&
          before.currency === value.currency && before.accountId === value.accountId) return value;
        // Joining an account the autónomo's other contracts already settle moves none of its history: their receipts stay
        // theirs to link. The history guard is for an account passing from one contract to another.
        if (!others.length || account) protectBankHistory(value, account);
        // Keep these records in the existing snapshot layout. BEGIN IMMEDIATE serializes the account check and write.
        db.prepare(`INSERT INTO ledger_registry_records (kind, id, body) VALUES ('settlement', ?, ?)
          ON CONFLICT(kind, id) DO UPDATE SET body=excluded.body`).run(contract.id, JSON.stringify(after));
        journal(author, "setSettlement", after, before ?? null);
        return value;
      });
    },
    settlementForContract(actor: Actor | null, { clientId, contractId }: Pick<Settlement, "clientId" | "contractId">): Settlement | null {
      requireAccess(actor, "settlement");
      const record = find("settlement", contractId);
      return record?.kind === "settlement" && record.clientId === clientId ? settlementValue(record) : null;
    },
    /** Every contract the account settles (several only for the autónomo's contracts); none — an empty list. */
    settlementsByAccount(actor: Actor | null, { accountId }: Pick<Settlement, "accountId">): Settlement[] {
      requireAccess(actor, "settlement");
      return settlementsOnAccount(accountId).map(settlementValue);
    },
    settlementByAccount(actor: Actor | null, { accountId }: Pick<Settlement, "accountId">): Settlement | null {
      requireAccess(actor, "settlement");
      const record = findSettlementByAccount(accountId);
      return record ? settlementValue(record) : null;
    },
    list(actor: Actor | null, kind: RecordKind, { after = 0, limit = 50 }: Page) {
      requireAccess(actor, kind);
      if (kind === "employmentDocument") throw new RegistryError("invalid", "Для трудовых документов нужен клиент.");
      const rows = db.prepare(`SELECT sequence, body FROM ledger_registry_records
        WHERE kind=? AND sequence>? ORDER BY sequence LIMIT ?`).all(kind, after, limit + 1);
      return pageRows(rows, limit, row => decode(row.body));
    },
    file(actor: Actor | null, id: string) {
      requireAccess(actor, "signedFile");
      return readFile(requireRecord("signedFile", id));
    },
    uploadEmployment(actor: Actor | null, input: EmploymentUpload) {
      const author = requireAccess(actor, "employmentDocument", true);
      const value = employmentUpload.parse(input);
      return registryTransaction(db, () => {
        requireEmploymentContract(value);
        if (find("employmentDocument", value.id)) throw new RegistryError("conflict", "Документ с таким идентификатором уже существует.");
        const record = { kind: "employmentDocument", ...saveFile(value) } satisfies EmploymentDocument;
        insert(author, record);
        return record;
      });
    },
    listEmployment(actor: Actor | null, { clientId, type, year, after = 0, limit = 50 }: Page &
      { clientId: string; type?: EmploymentDocument["type"]; year?: number }) {
      requireAccess(actor, "employmentDocument");
      const rows = db.prepare(`SELECT d.sequence, d.body FROM ledger_registry_records d
        JOIN ledger_registry_records c ON c.kind='contract' AND c.id=json_extract(d.body, '$.contractId')
          AND json_extract(c.body, '$.clientId')=?
        JOIN ledger_registry_records client ON client.kind='client' AND client.id=json_extract(c.body, '$.clientId')
        JOIN ledger_registry_records s ON s.kind='settlement' AND s.id=c.id
          AND json_extract(s.body, '$.clientId')=client.id AND json_extract(s.body, '$.contractId')=c.id
          AND json_extract(s.body, '$.contour')='employment'
        WHERE d.kind='employmentDocument' AND json_extract(d.body, '$.clientId')=? AND d.sequence>?
          AND (? IS NULL OR json_extract(d.body, '$.type')=?)
          AND (? IS NULL OR json_extract(d.body, '$.year')=?)
        ORDER BY d.sequence LIMIT ?`).all(clientId, clientId, after, type ?? null, type ?? null,
          year ?? null, year ?? null, limit + 1);
      return pageRows(rows, limit, row => {
        const record = decode(row.body);
        if (record.kind !== "employmentDocument") throw new Error("Повреждён тип документа.");
        return record;
      });
    },
    employmentFile(actor: Actor | null, { id, clientId, contractId }: { id: string; clientId: string; contractId: string }) {
      requireAccess(actor, "employmentDocument");
      const record = requireRecord("employmentDocument", id);
      if (record.clientId !== clientId || record.contractId !== contractId) {
        throw new RegistryError("not_found", "Документ не найден для выбранного договора.");
      }
      requireEmploymentContract(record);
      return readFile(record);
    },
    journal(actor: Actor | null, { after, limit = 50, newestFirst = false }: Page & { newestFirst?: boolean }) {
      requireAccess(actor, "journal");
      const rows = newestFirst
        ? db.prepare("SELECT * FROM ledger_registry_journal WHERE ? IS NULL OR sequence<? ORDER BY sequence DESC LIMIT ?")
          .all(after ?? null, after ?? null, limit + 1)
        : db.prepare("SELECT * FROM ledger_registry_journal WHERE sequence>? ORDER BY sequence LIMIT ?").all(after ?? 0, limit + 1);
      return pageRows(rows, limit, row => ({
        sequence: Number(row.sequence), actorId: String(row.actor_id), at: String(row.at),
        kind: row.kind as RecordKind, recordId: String(row.record_id), action: row.action as JournalEntry["action"],
        before: row.before_body === null ? null : decode(row.before_body), after: named(row.kind as RecordKind, String(row.record_id), decode(row.after_body)),
        ...personalChanges(Number(row.sequence)),
      }));
    },
  };
}
