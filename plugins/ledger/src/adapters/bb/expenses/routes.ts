import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { duplicateExpenseMessage, maxOriginalBytes, original, expenseRouteSchemas, type Original, type OriginalUpload } from "../../../core/expenses/contracts.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { createMailSource } from "./mail-source.ts";
import { decodeOriginal } from "./original-format.ts";
import { openExpenseStore } from "./store.ts";
import { noteExpenseEdit, noteGate } from "../periods/dry.ts";
import type { ImportDatabase } from "../import.ts";
import { missingPlaceMessage } from "./place.ts";
import { createTelegramSource, type AuthorizeTelegramThread } from "./telegram-source.ts";
import type { AgentToolSelection } from "../composition/agent-tools.ts";

export const expenseRoutes = defineRpcContract(expenseRouteSchemas);
const originalSelection = z.strictObject({ projectId: original.shape.projectId, expenseId: original.shape.expenseId });
const originalReads = defineRpcContract({
  expense_original_list: {
    input: originalSelection.extend({ after: original.shape.id.optional() }),
    output: z.array(original).max(100),
  },
  expense_original_get: {
    input: originalSelection.extend({ originalId: original.shape.id }),
    output: z.strictObject({ original, contentBase64: z.base64().min(4).max(4 * Math.ceil(maxOriginalBytes / 3)) }),
  },
});
type Operation = keyof typeof expenseRouteSchemas | keyof typeof originalReads;
type Authorize = (request: {
  operation: Operation; projectId: string; context: ExperimentalPluginRpcHandlerContext;
}) => boolean | Promise<boolean>;

function refuse(code: "forbidden" | "invalid" | "not_found" | "conflict", message: string): never {
  throw new experimental_PluginRpcRefusal({ code, message });
}

export function registerExpenseRoutes(bb: BbPluginApi, authorize: Authorize, options?: {
  authorizeTelegramThread?: AuthorizeTelegramThread;
  /** The plugin's shared agent tool selection. */
  agentTools?: AgentToolSelection;
  telegramSession?: (context: ExperimentalPluginRpcHandlerContext) => string | undefined;
  beforeOriginalWrite?: () => void;
  /** The general ledger or a registry project: the same check as `expenses.create` (see `place.ts`). */
  placeExists?: (projectId: string) => boolean;
  /** A confirmed calculation holds the expense: saving over it is refused. */
  locked?: (key: { projectId: string; expenseId: string }) => boolean;
}) {
  const store = openExpenseStore(bb.storage.database());
  const db = bb.storage.database() as unknown as ImportDatabase;
  const mail = createMailSource(bb.sdk.plugins);
  const telegram = createTelegramSource(bb, options?.authorizeTelegramThread, options?.agentTools);

  function telegramSession(context: ExperimentalPluginRpcHandlerContext) {
    return options?.telegramSession?.(context) ?? refuse("forbidden", "Требуется действующая сессия Telegram.");
  }

  async function check(operation: Operation, projectId: string, context: ExperimentalPluginRpcHandlerContext) {
    context.experimental_signal.throwIfAborted();
    if (await authorize({ operation, projectId, context }) !== true) {
      refuse("forbidden", "Нет доступа к расходам проекта.");
    }
    context.experimental_signal.throwIfAborted();
  }

  async function upload(value: OriginalUpload, context: ExperimentalPluginRpcHandlerContext) {
    const { projectId, expenseId, kind, name, content, source } = value;
    await check("expense_original_upload", projectId, context);
    const decoded = decodeOriginal(content);
    if (!decoded) refuse("invalid", "Загрузите оригинал в PDF, JPEG, PNG или WebP размером до 5 МиБ.");
    const { bytes, format } = decoded;
    let provenance: Original["provenance"];
    if (source.kind === "mail") {
      const entries = await mail.attachments(source.accountId, source.messageId, context.experimental_signal);
      const attachment = entries[source.attachmentIndex];
      if (!attachment || attachment.size !== bytes.length
        || attachment.type.toLowerCase() !== format || (attachment.name !== null && attachment.name !== name)) {
        refuse("invalid", "Файл не совпадает с метаданными выбранного вложения Mail.");
      }
      await check("expense_original_upload", projectId, context);
      provenance = { ...source, verification: "metadata_match" };
    } else {
      provenance = { ...source, verification: "manual" };
    }
    const hash = sha256(bytes);
    const id = sha256(JSON.stringify([expenseId, kind, name, hash, provenance]));
    context.experimental_signal.throwIfAborted();
    options?.beforeOriginalWrite?.();
    return store.saveOriginal({ id, projectId, expenseId, kind, name, format, size: bytes.length, sha256: hash, provenance }, bytes)
      ?? refuse("not_found", "Расход в этом проекте не найден.");
  }

  bb.rpc.register(expenseRoutes, {
    async expense_create(value, context) {
      await check("expense_create", value.projectId, context);
      if (options?.placeExists && !options.placeExists(value.projectId)) refuse("not_found", missingPlaceMessage);
      // Its own project first: a repeat there is «уже существует», whatever twin another project holds.
      if (!store.find(value.projectId, value.id) && store.elsewhere(value.projectId, value.id)) refuse("conflict", duplicateExpenseMessage(value.id));
      const created = store.create(value) ?? refuse("conflict", "Расход с таким идентификатором уже существует.");
      noteGate(db, "expense.create", `expense:${value.projectId}:${value.id}`, [value.date]);
      return created;
    },
    async expense_save(value, context) {
      await check("expense_save", value.projectId, context);
      if (options?.placeExists && !options.placeExists(value.projectId)) refuse("not_found", missingPlaceMessage);
      if (options?.locked?.({ projectId: value.projectId, expenseId: value.id })) {
        refuse("conflict", "Трата вошла в подтверждённый расчёт: её нельзя изменить или перенести.");
      }
      // A new expense under an id another project has would be a second expense, not a move; an existing one (a twin of
      // an earlier version included) stays editable in its own project.
      if (!store.find(value.projectId, value.id) && store.elsewhere(value.projectId, value.id)) refuse("conflict", duplicateExpenseMessage(value.id));
      const before = store.find(value.projectId, value.id);
      const saved = store.save(value);
      // K3c-1, dry mode: a new expense is a create; an existing one an edit of the day it had and the day it gets — when
      // the save changes it (a repeat changes nothing).
      if (JSON.stringify(before) !== JSON.stringify(store.find(value.projectId, value.id))) {
        if (before) noteExpenseEdit(db, `expense:${value.projectId}:${value.id}`, before.date, value.date);
        else noteGate(db, "expense.create", `expense:${value.projectId}:${value.id}`, [value.date]);
      }
      return saved;
    },
    async expense_list({ projectId, after }, context) {
      await check("expense_list", projectId, context);
      return store.list(projectId, after);
    },
    expense_original_upload: upload,
    async expense_mail_attachments({ projectId, accountId, messageId }, context) {
      await check("expense_mail_attachments", projectId, context);
      const entries = await mail.attachments(accountId, messageId, context.experimental_signal);
      await check("expense_mail_attachments", projectId, context);
      return entries;
    },
    async expense_source_search(input, context) {
      await check("expense_source_search", input.projectId, context);
      if (input.source === "telegram") return telegram.start(input, context.experimental_signal, telegramSession(context));
      const page = await mail.search(input.accountId, input.query, input.cursor, context.experimental_signal);
      await check("expense_source_search", input.projectId, context);
      return page;
    },
    async expense_telegram_search_result({ projectId, requestId }, context) {
      await check("expense_telegram_search_result", projectId, context);
      const result = await telegram.read(projectId, requestId, context.experimental_signal, telegramSession(context));
      await check("expense_telegram_search_result", projectId, context);
      return result;
    },
  }, { experimental_discoverable: false });

  bb.rpc.register(originalReads, {
    async expense_original_list({ projectId, expenseId, after }, context) {
      await check("expense_original_list", projectId, context);
      return store.listOriginals(projectId, expenseId, after);
    },
    async expense_original_get({ projectId, expenseId, originalId }, context) {
      await check("expense_original_get", projectId, context);
      const file = store.getOriginal(projectId, expenseId, originalId)
        ?? refuse("not_found", "Оригинал расхода не найден.");
      await check("expense_original_get", projectId, context);
      const { bytes, ...metadata } = file;
      return { original: metadata, contentBase64: bytes.toString("base64") };
    },
  }, { experimental_discoverable: false });

  // Trusted in-process export. The snapshot caller owns authorization and its transaction.
  return { readOriginals: store.readOriginals };
}
