// «Юридическая оценка договора» wired to BB: the queue fed by signed files attached in the registry, the agents' threads
// through `threads.spawn` after a probe of BB's model list, their end by thread events, the queue's tick, the agents' two
// tools and the owner's contractReview.* RPC. The registry is read here (contracts, versions, signed files, settlement,
// rates) and the expense marks for compensations: the review never writes into them.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ReviewProfile } from "../../../core/contract-review/contract.ts";
import type { LedgerFacts } from "../../../core/contract-review/reconcile.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import type { Actor, RegistryRecord } from "../../../core/registry/model.ts";
import { personalProject } from "../agent-run/personal.ts";
import { spawnAgentThread } from "../agent-run/spawn.ts";
import { createActionOwner } from "../contract-actions/owner.ts";
import { registerActionRpc } from "../contract-actions/rpc.ts";
import { createActionRunner } from "../contract-actions/runner.ts";
import { openContractActionStore } from "../contract-actions/store.ts";
import { registerActionTools } from "../contract-actions/tools.ts";
import { createReviewOwner, type ContractFacts } from "../contract-review/owner.ts";
import { registerReviewRpc } from "../contract-review/rpc.ts";
import { createReviewRunner, type ContractFile, type ModelProbe, type RunnerDeps } from "../contract-review/runner.ts";
import { openContractReviewStore } from "../contract-review/store.ts";
import { fileLines } from "../contract-review/text-source.ts";
import { registerReviewTools } from "../contract-review/tools.ts";
import type { ImportDatabase } from "../import.ts";
import { openInvoiceStore } from "../invoices/store.ts";
import type { AgentToolSelection } from "./agent-tools.ts";

/** Every ten minutes: the queue moves on, expired requests close. */
export const contractReviewSchedule = "*/10 * * * *";

type RegistryFiles = { file(actor: Actor | null, id: string): { contentBase64: string } };

function json(value: unknown): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
const tableExists = (db: ImportDatabase, table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));

/** The registry as the review reads it. */
export function registryContracts(db: ImportDatabase): ContractFacts {
  const record = (kind: string, id: string) => json(db.prepare("SELECT body FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id)?.body);
  const contract = (id: string) => record("contract", id);
  const client = (id: string) => {
    const clientId = contract(id)?.clientId;
    return typeof clientId === "string" ? record("client", clientId) : null;
  };
  return {
    exists: id => contract(id) !== null,
    latestFile(contractId): ContractFile | null {
      const row = db.prepare(`SELECT f.body AS body FROM ledger_registry_records f
        JOIN ledger_registry_records v ON v.kind='contractVersion' AND v.id = json_extract(f.body, '$.versionId')
        WHERE f.kind='signedFile' AND json_extract(v.body, '$.contractId') = ?
        ORDER BY json_extract(v.body, '$.version') DESC, f.sequence DESC LIMIT 1`).get(contractId);
      const body = row && json(row.body);
      return body && typeof body.id === "string" && typeof body.sha256 === "string"
        ? { id: body.id, name: String(body.name ?? body.id), sha256: body.sha256 } : null;
    },
    fileName(fileId) {
      const body = record("signedFile", fileId);
      return body && typeof body.name === "string" ? body.name : null;
    },
    facts(contractId): LedgerFacts {
      const value = contract(contractId);
      const settlement = record("settlement", contractId);
      const rates = db.prepare("SELECT DISTINCT json_extract(body, '$.currency') AS currency FROM ledger_registry_records WHERE kind='rate' AND json_extract(body, '$.contractId')=?")
        .all(contractId).map(row => String(row.currency));
      const clientId = value?.clientId;
      const compensations = typeof clientId === "string" && tableExists(db, "ledger_expense_marks") ? Number(db.prepare(`SELECT count(*) AS n FROM ledger_expense_marks
        WHERE json_extract(body, '$.compensation.clientId')=? AND json_extract(body, '$.compensation.state') <> 'none'`).get(clientId)?.n ?? 0) : 0;
      const currencies = [...new Set([...typeof settlement?.currency === "string" ? [settlement.currency] : [], ...rates])];
      return { paymentTermDays: typeof value?.paymentTermDays === "number" ? value.paymentTermDays : null, currencies, compensations,
        irpfRetention: value?.irpfRetention === "15" || value?.irpfRetention === "7" ? value.irpfRetention : null };
    },
    defaultProfile(contractId): ReviewProfile {
      const kind = client(contractId)?.taxKind;
      return { ownerRole: "provider", counterpartyKind: kind === "es_individual" || kind === "eu_individual" ? "individual" : "company" };
    },
    header(contractId) {
      const value = contract(contractId);
      const party = client(contractId);
      const business = typeof party?.businessId === "string" ? record("business", party.businessId) : null;
      return { reference: String(value?.reference ?? contractId), ownerName: String(business?.name ?? "Владелец"),
        counterpartyName: String(party?.legalName ?? party?.name ?? "Контрагент") };
    },
    contracts: () => db.prepare("SELECT body FROM ledger_registry_records WHERE kind='contract' ORDER BY sequence").all().flatMap(row => {
      const body = json(row.body);
      return body && typeof body.id === "string" && typeof body.clientId === "string"
        ? [{ contractId: body.id, clientId: body.clientId, clientName: String(record("client", body.clientId)?.name ?? body.clientId),
          reference: String(body.reference ?? body.id) }] : [];
    }),
  };
}

const pushed = z.object({ ok: z.literal(true), channels: z.array(z.string()) });
const loadErrors: Record<string, string> = { auth_required: "провайдер требует входа", failed: "список моделей не загрузился",
  missing_executable: "провайдер не установлен", provider_unavailable: "провайдер недоступен", timeout: "провайдер не ответил вовремя" };

export function openContractReview(bb: BbPluginApi, owner: BbPluginApi, deps: { db: ImportDatabase; registry: RegistryFiles; actor: Actor;
  agentTools: AgentToolSelection; authorize: () => unknown }) {
  const store = openContractReviewStore(deps.db);
  const contracts = registryContracts(deps.db);
  const host: Pick<RunnerDeps, "agentProject" | "probe" | "spawn" | "threadState" | "stop" | "delay" | "now"> = {
    agentProject: personalProject(args => bb.sdk.projects.list(args) as Promise<{ id: string; kind?: string }[]>),
    async probe(projectId, providerId, model): Promise<ModelProbe> {
      const answer = await bb.sdk.providers.models({ projectId, providerId });
      if (answer.modelLoadError) return { ok: false, reason: `${loadErrors[answer.modelLoadError.code] ?? "ошибка провайдера"}.` };
      return answer.models.some(row => row.model === model || row.id === model) ? { ok: true } : { ok: false, reason: "провайдер её не предлагает." };
    },
    spawn: request => spawnAgentThread(bb.sdk, request),
    async threadState(threadId) {
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        if (thread.archivedAt || thread.deletedAt) return "ended";
        return thread.status === "error" ? "failed" : thread.status === "idle" || thread.status === "stopping" ? "ended" : "working";
      } catch (error) {
        return (error as { code?: unknown }).code === "not_found" ? "ended" : "unknown";
      }
    },
    async stop(threadId) {
      await bb.sdk.threads.stop({ threadId });
    },
    delay: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref?.()),
    now: () => new Date(),
  };
  const runner = createReviewRunner({
    db: deps.db, store, latestFile: contracts.latestFile,
    readFile: fileId => Buffer.from(deps.registry.file(deps.actor, fileId).contentBase64, "base64"),
    extract: fileLines,
    profile: contractId => store.profile(contractId) ?? contracts.defaultProfile(contractId),
    ...host,
  });
  registerReviewTools(bb, runner, deps.agentTools);
  // Quick actions on a contract: packages of documents by the same agents' rules, from an accepted assessment.
  const actionStore = openContractActionStore(deps.db);
  const invoices = openInvoiceStore(deps.db, () => new Date().toISOString());
  const actions = createActionRunner({ db: deps.db, store: actionStore, reviews: store, profile: contractId => store.profile(contractId) ?? contracts.defaultProfile(contractId),
    agentProject: host.agentProject, probe: host.probe, spawn: host.spawn, threadState: host.threadState, stop: host.stop, delay: host.delay, now: host.now,
    finalInvoice(contractId, date, requestId) {
      const month = date.slice(0, 7);
      const shown = `${month.slice(5, 7)}.${month.slice(0, 4)}`;
      try {
        const draft = invoices.draftFromMonth(deps.actor, requestId, contractId, month);
        return { invoiceId: draft.id, note: `Черновик итогового счёта за ${shown} создан в «Счетах»: не выпущен и без номера — проверьте и выпустите сами.` };
      } catch (error) {
        if (error instanceof SettlementError && error.code === "not_found") {
          return { invoiceId: null, note: `Месяц ${shown} ещё не закрыт: итоговый счёт за работы до даты расторжения сделайте в «Счетах» после закрытия месяца.` };
        }
        return { invoiceId: null, note: `Черновик итогового счёта не создан: ${error instanceof Error ? error.message.slice(0, 200) : "ошибка Ledger"}` };
      }
    } });
  registerActionTools(bb, actions, deps.agentTools);
  const actionOwner = createActionOwner({ store: actionStore, reviews: store, runner: actions, contracts, now: host.now,
    async push(message) {
      const result = await bb.sdk.plugins.callRpc({ pluginId: "push-notifications", method: "notifications.send", input: message, outputSchema: pushed });
      if (!result.channels.length) throw new Error("Уведомление никуда не доставлено.");
    } });
  registerActionRpc(owner, actionOwner, deps.authorize);
  bb.events.on("thread.idle", async ({ thread }) => {
    await runner.threadSettled(thread.id, "idle", null);
    await actions.threadSettled(thread.id, "idle", null);
  });
  bb.events.on("thread.failed", async ({ thread, error }) => {
    await runner.threadSettled(thread.id, "failed", error);
    await actions.threadSettled(thread.id, "failed", error);
  });
  bb.background.schedule("contract-review", contractReviewSchedule, async () => {
    await runner.tick();
    await actions.tick();
    await actionOwner.remind();
  });
  const reviewOwner = createReviewOwner({ db: deps.db, store, runner, contracts, now: () => new Date() });
  registerReviewRpc(owner, reviewOwner, deps.authorize);
  // Runs left in the queue by a restart move on.
  void runner.schedule();
  return {
    runner, owner: reviewOwner, actions, actionOwner,
    /** A record added through `registry.add`: a signed file of a contract version queues its assessment. */
    added(record: RegistryRecord) {
      if (record.kind !== "signedFile") return;
      const contractId = json(deps.db.prepare("SELECT body FROM ledger_registry_records WHERE kind='contractVersion' AND id=?").get(record.versionId)?.body)?.contractId;
      if (typeof contractId === "string") runner.enqueue(contractId, "upload");
    },
  };
}
