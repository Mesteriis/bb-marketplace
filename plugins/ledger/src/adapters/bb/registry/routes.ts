import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  RegistryError, closeRateInput, employmentDocument, employmentFile, employmentList, employmentPage, employmentUpload,
  id, journalEntry, journalPage, originalResponse, page, rate, rateAt, recordInput, recordKind, registryRecord,
  settlement, settlementByAccount, settlementForContract, updateInput, type Actor,
} from "../../../core/registry/model.ts";
import type { ImportDatabase } from "../import.ts";
import { migrateRegistry, registryTransaction } from "./migration.ts";
import { redactJournals } from "./journal-privacy.ts";
import { createRegistryStore } from "./store.ts";
import { cardFile } from "./card-export.ts";
import { cardAccounts } from "./card-accounts.ts";
import { savingsAccount } from "../accounts/store.ts";
import { UnprintableError } from "../billing/pdf.ts";
import { cardRefusal, type CardRecord } from "../../../core/registry/card.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";

const guardedUpdate = z.strictObject({ record: updateInput, expected: updateInput });
const next = z.number().int().positive().nullable();
export const registryRpcContract = defineRpcContract({
  "registry.add": { input: recordInput, output: registryRecord },
  "registry.update": { input: z.union([updateInput, guardedUpdate]), output: registryRecord },
  "registry.closeRate": { input: closeRateInput, output: rate },
  "registry.rateOn": { input: rateAt, output: rate.nullable() },
  "registry.setSettlement": { input: settlement, output: settlement },
  "registry.settlementForContract": { input: settlementForContract, output: settlement.nullable() },
  "registry.settlementByAccount": { input: settlementByAccount, output: settlement.nullable() },
  "registry.list": {
    input: page.extend({ kind: recordKind }),
    output: z.strictObject({ items: z.array(registryRecord), next }),
  },
  "registry.file": {
    input: z.strictObject({ id }),
    output: originalResponse,
  },
  "registry.employment.upload": { input: employmentUpload, output: employmentDocument },
  "registry.employment.list": { input: employmentList, output: employmentPage },
  "registry.employment.file": { input: employmentFile, output: originalResponse },
  "registry.journal": { input: journalPage, output: z.strictObject({ items: z.array(journalEntry), next }) },
  /** «Реквизиты для договора и оплаты» of a business or a client as a file (PDF or DOCX, RU / EN / ES). */
  /** The business's accounts in «Банковские счета» to link to its card: masked. */
  "registry.cardAccounts": {
    input: z.strictObject({ businessId: id }),
    output: z.strictObject({ items: z.strictObject({ id: z.string(), label: z.string(), currency: z.string() }).array(),
      linked: z.strictObject({ id: z.string(), label: z.string() }).array() }),
  },
  "registry.cardExport": {
    input: z.strictObject({ kind: z.enum(["business", "client"]), id, language: z.enum(["ru", "en", "es"]), format: z.enum(["pdf", "docx"]) }),
    output: z.strictObject({ name: z.string(), contentType: z.string(), contentBase64: z.string() }),
  },
});

// Resolve only from trusted host policy. The SDK client caller has no user identity.
export type ResolveRegistryActor = (context: ExperimentalPluginRpcHandlerContext) => Actor | null;

/**
 * `added` — after a record is added through `registry.add` (the contract review queues a signed file's assessment).
 * `changed` — after a record or a settlement is written: the owner's accounts follow the registry here, not in a read. It
 * never throws: the write stands. The payslips are not parsed here (only `payslipUploaded`).
 */
export function registerRegistryRoutes(bb: BbPluginApi, resolveActor: ResolveRegistryActor,
  hooks: {
    added?(record: z.infer<typeof registryRecord>): void;
    changed?(): void;
    /** After the `registry.setSettlement` that moved a contract from the key `accountId` to another. */
    replaced?(accountId: string): void;
    /** After a payslip's upload: its figures are parsed and kept; the answer waits for it. */
    payslipUploaded?(): Promise<void>;
  } = {}) {
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  function prepareRegistry() {
    try {
      migrateRegistry(db);
      registryTransaction(db, () => redactJournals(db));
      return { available: true, registryDb: db };
    } catch {
      const unavailable = () => {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: "Реестр Ledger недоступен." });
      };
      return { available: false, registryDb: { exec: unavailable, prepare: unavailable } };
    }
  }

  const { available, registryDb } = prepareRegistry();
  /** The card of a record being written (review 2 of the card): its shape, and the business's new links to accounts. */
  const registry = createRegistryStore(registryDb, (record, before) => {
    if ((record.kind !== "business" && record.kind !== "client") || !record.card) return;
    const refusal = cardRefusal(record.kind, record.card);
    if (refusal) throw new RegistryError("invalid", refusal);
    if (record.kind !== "business" || !record.card.accounts?.length) return;
    const linked = before?.kind === "business" ? before.card?.accounts ?? [] : [];
    const problem = cardAccounts(registryDb).writeRefusal(record.id, record.card.accounts, linked);
    if (problem) throw new RegistryError("invalid", problem);
  });

  function run<T>(context: ExperimentalPluginRpcHandlerContext, handler: (actor: Actor | null) => T): T {
    try {
      return handler(resolveActor(context));
    } catch (error) {
      if (error instanceof RegistryError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }

  function runEmployment<T>(context: ExperimentalPluginRpcHandlerContext, handler: (actor: Actor | null) => T): T {
    return run(context, actor => handler(context.experimental_caller.kind === "client" ? actor : null));
  }

  /** The write's answer, after what follows the registry has followed it. */
  function changed<T>(value: T): T {
    hooks.changed?.();
    return value;
  }

  bb.rpc.register(registryRpcContract, {
    "registry.add": (input, context) => changed(run(context, actor => {
      const record = registry.add(actor, input);
      // The record stands whatever the hook does: a failure there is the hook's own (the review says it in its journal).
      try {
        hooks.added?.(record);
      } catch {
        // nothing: the registry's answer is the record
      }
      return record;
    })),
    "registry.update": (input, context) => changed(run(context, actor =>
      "record" in input ? registry.update(actor, input.record, input.expected) : registry.update(actor, input))),
    "registry.closeRate": (input, context) => run(context, actor => registry.closeRate(actor, input)),
    "registry.rateOn": (input, context) => run(context, actor => registry.rateOn(actor, input)),
    "registry.setSettlement": (input, context) => run(context, actor => {
      const before = registry.settlementForContract(actor, input)?.accountId ?? null;
      // The screen offers no savings account; a key typed by hand, by an agent or an import reaches here (small slice 14).
      if (savingsAccount(registryDb, input.accountId)) {
        throw new RegistryError("invalid", "Накопительный счёт ведётся без реквизитов: расчётным счётом договора он быть не может. Выберите текущий счёт.");
      }
      const value = changed(registry.setSettlement(actor, input));
      if (before !== null && before !== value.accountId) hooks.replaced?.(before);
      return value;
    }),
    "registry.settlementForContract": (input, context) => run(context, actor => registry.settlementForContract(actor, input)),
    "registry.settlementByAccount": (input, context) => run(context, actor => registry.settlementByAccount(actor, input)),
    "registry.list": ({ kind, ...input }, context) => run(context, actor => registry.list(actor, kind, input)),
    "registry.file": ({ id }, context) => run(context, actor => registry.file(actor, id)),
    "registry.employment.upload": async (input, context) => {
      const record = runEmployment(context, actor => registry.uploadEmployment(actor, input));
      await hooks.payslipUploaded?.();
      return record;
    },
    "registry.employment.list": (input, context) => runEmployment(context, actor => registry.listEmployment(actor, input)),
    "registry.employment.file": (input, context) => runEmployment(context, actor => registry.employmentFile(actor, input)),
    "registry.journal": (input, context) => run(context, actor => registry.journal(actor, input)),
    "registry.cardAccounts": ({ businessId }, context) => run(context, actor => {
      const record = registry.card(actor, "business", businessId);
      const accounts = cardAccounts(registryDb);
      return { items: accounts.options(businessId), linked: accounts.linked(record.kind === "business" ? record.card?.accounts ?? [] : []) };
    }),
    "registry.cardExport": ({ kind, id: recordId, language, format }, context) => run(context, actor => {
      const record = registry.card(actor, kind, recordId);
      let file: ReturnType<typeof cardFile>;
      try {
        const card = (record as CardRecord).card;
        const owned = record.kind === "business" && card?.accounts?.length ? cardAccounts(registryDb).banks(record.id, card.accounts) : undefined;
        file = cardFile(record as CardRecord, language, format, ledgerDay(new Date()), owned);
      } catch (error) {
        if (error instanceof UnprintableError) throw new RegistryError("invalid", `${error.message} Выгрузите DOCX или поправьте поле карточки.`);
        throw error;
      }
      return { name: file.name, contentType: file.contentType, contentBase64: file.bytes.toString("base64") };
    }),
  }, { experimental_discoverable: false });
  return { registry, available, registryDb };
}
