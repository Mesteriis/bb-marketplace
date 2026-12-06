// «Юридическая оценка договора» wired to BB: the queue fed by signed files attached in the registry, the agents' threads
// through `threads.spawn` after a probe of BB's model list, their end by thread events, the queue's tick, the agents' two
// tools and the owner's contractReview.* RPC. The registry is read here (contracts, versions, signed files, settlement,
// rates) and the expense marks for compensations: the review never writes into them.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ReviewProfile } from "../../../core/contract-review/contract.ts";
import type { LedgerFacts } from "../../../core/contract-review/reconcile.ts";
import type { Actor, RegistryRecord } from "../../../core/registry/model.ts";
import { spawnAgentThread } from "../agent-run/spawn.ts";
import { createReviewOwner, type ContractFacts } from "../contract-review/owner.ts";
import { registerReviewRpc } from "../contract-review/rpc.ts";
import { createReviewRunner, type ContractFile, type ModelProbe } from "../contract-review/runner.ts";
import { openContractReviewStore } from "../contract-review/store.ts";
import { fileLines } from "../contract-review/text-source.ts";
import { registerReviewTools } from "../contract-review/tools.ts";
import type { ImportDatabase } from "../import.ts";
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

const loadErrors: Record<string, string> = { auth_required: "провайдер требует входа", failed: "список моделей не загрузился",
  missing_executable: "провайдер не установлен", provider_unavailable: "провайдер недоступен", timeout: "провайдер не ответил вовремя" };

export function openContractReview(bb: BbPluginApi, owner: BbPluginApi, deps: { db: ImportDatabase; registry: RegistryFiles; actor: Actor;
  agentTools: AgentToolSelection; authorize: () => unknown }) {
  const store = openContractReviewStore(deps.db);
  const contracts = registryContracts(deps.db);
  const runner = createReviewRunner({
    db: deps.db, store, latestFile: contracts.latestFile,
    readFile: fileId => Buffer.from(deps.registry.file(deps.actor, fileId).contentBase64, "base64"),
    extract: fileLines,
    profile: contractId => store.profile(contractId) ?? contracts.defaultProfile(contractId),
    fallbackProjectId() {
      if (!tableExists(deps.db, "ledger_radar_settings")) return null;
      const id = json(deps.db.prepare("SELECT body FROM ledger_radar_settings WHERE id=1").get()?.body)?.projectId;
      return typeof id === "string" && id ? id : null;
    },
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
    delay: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()),
    now: () => new Date(),
  });
  registerReviewTools(bb, runner, deps.agentTools);
  bb.events.on("thread.idle", async ({ thread }) => runner.threadSettled(thread.id, "idle", null));
  bb.events.on("thread.failed", async ({ thread, error }) => runner.threadSettled(thread.id, "failed", error));
  bb.background.schedule("contract-review", contractReviewSchedule, () => runner.tick());
  const reviewOwner = createReviewOwner({ db: deps.db, store, runner, contracts, now: () => new Date(), async projects() {
    const projects = await bb.sdk.projects.list();
    return projects.map(project => ({ id: project.id, name: project.name })).slice(0, 200);
  } });
  registerReviewRpc(owner, reviewOwner, deps.authorize);
  // Runs left in the queue by a restart move on.
  void runner.schedule();
  return {
    runner, owner: reviewOwner,
    /** A record added through `registry.add`: a signed file of a contract version queues its assessment. */
    added(record: RegistryRecord) {
      if (record.kind !== "signedFile") return;
      const contractId = json(deps.db.prepare("SELECT body FROM ledger_registry_records WHERE kind='contractVersion' AND id=?").get(record.versionId)?.body)?.contractId;
      if (typeof contractId === "string") runner.enqueue(contractId, "upload");
    },
  };
}
