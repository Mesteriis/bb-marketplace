import { ownsMapRefresh } from "../storage/project-map-refresh.ts";
import { readIntroductionOptions } from "../storage/pipeline-introduction.ts";
// Контракт продукта (P5-03, ТЗ R09): черновик и принятие исходного контракта — переходы над транзакцией вызывающего.
// Операции каталога и права — P5-03b; изменение принятого плана и статус `superseded` — P5-05.
// Отказ — значение результата, строк и событий +0; устаревшая ревизия кампании — штатный `conflict` единицы работы.
// Каждый успех: `campaign.rev` +1 и одно событие в той же функции, что и записи (правило А). Порядок отказов — таблица карточки.
import { z } from "zod";
import type { EntityRef } from "../storage/hash-chain.ts";
import { appendEvent, type EventActor, type EventInput } from "../storage/journal.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { nextRevision, planDiff } from "./plan-revision.ts";
import { cleanerOf } from "../storage/sanitizer.ts";

export type Refusal =
  | "invalid_payload" | "campaign_not_found" | "scope_mismatch" | "campaign_completed" | "campaign_state_invalid" | "campaign_paused"
  | "owner_required" | "draft_exists" | "change_request_required" | "immutable_revision" | "requirement_conflict" | "history_invalid";

export const refused = (code: Refusal) => ({ ok: false, code }) as const;
export const succeeded = <T>(value: T) => ({ ok: true, value }) as const;

/** Непустая строка входа; значение сохраняется как есть. */
export const filled = z.string().refine((value) => value.trim() !== "");

/** То, что переход не придумывает сам: кампания и ожидаемая ревизия, время, автор, поля события. */
export interface Caller {
  readonly campaignId: string;
  readonly expectedRev: number;
  readonly now: number;
  /** Субъект команды, в чьей транзакции идёт переход: автор строк и события, его вид — `authorized_by` решения. */
  readonly actor: EventActor;
  readonly event: {
    readonly id: string;
    readonly originNodeId: string;
    readonly correlationId: string;
    readonly causationId?: string;
    readonly commandId?: string;
    readonly permission?: unknown;
  };
}

const CallerShape = z.object({
  campaignId: filled, expectedRev: z.number().int().nonnegative(), now: z.number().int(), actor: z.object({ kind: filled, id: filled }),
});
/** Вид субъекта, который вправе принимать контракт и отзывать требование (строка 5а, D560). */
export const OWNER_KIND = "user";

/** Строка 1: ожидаемая ревизия, целое время, субъект, новые идентификаторы и тело по форме; `undefined` — `invalid_payload`. */
export function parseCall<S extends z.ZodType>(schema: S, caller: Caller, call: unknown): z.output<S> | undefined {
  if (!CallerShape.safeParse(caller).success) return undefined;
  const parsed = schema.safeParse(call);
  return parsed.success ? parsed.data : undefined;
}

interface Campaign {
  readonly state: string;
  readonly contract_rev_id: string | null;
  readonly rev: number;
}

const CLOSED: Readonly<Record<string, Refusal>> = { completed: "campaign_completed", cancelled: "campaign_state_invalid", paused: "campaign_paused" };
const OPEN: ReadonlySet<string> = new Set(["draft", "active"]);

/** Штатный `conflict`: условное обновление с чужой ревизией не находит строки, бросает и откатывает единицу работы. */
function conflict(tx: Tx, caller: Caller): void {
  tx.updateByRev({ table: "campaign", key: { column: "id", value: caller.campaignId }, rev: caller.expectedRev, set: { updated_at: caller.now } });
}

/** Строки 2–5: кампания есть, названное в запросе — её, ревизия та же, кампания открыта. */
export function enterCampaign(tx: Tx, caller: Caller, owned: () => boolean) {
  const campaign = tx.get<Campaign>("SELECT state, contract_rev_id, rev FROM campaign WHERE id = ?", [caller.campaignId]);
  if (!campaign) return refused("campaign_not_found");
  if (!owned()) return refused("scope_mismatch");
  if (campaign.rev !== caller.expectedRev) conflict(tx, caller);
  if (!OPEN.has(campaign.state)) return refused(CLOSED[campaign.state] ?? "campaign_state_invalid");
  return succeeded(campaign);
}

interface Revision {
  readonly campaign_id: string;
  readonly rev_no: number;
  readonly status: string;
  readonly scope_json: string | null;
}

export const readRevision = (reader: SqlReader, id: string) =>
  reader.get<Revision>("SELECT campaign_id, rev_no, status, scope_json FROM product_contract_revision WHERE id = ?", [id]);

/** Событие перехода: собирает запись, пишет её сам переход. */
export function eventOf(caller: Caller, action: string, entityRefs: readonly EntityRef[], payload: unknown): EventInput {
  return {
    ...caller.event, sourceTs: caller.now, receivedTs: caller.now, confidence: "observed", actor: caller.actor,
    action, entityRefs, result: "ok", payload,
  };
}

/** Принятый контракт виден по статусу ревизии и по ссылке кампании: расхождение — тоже «принят». */
const hasAccepted = (reader: SqlReader, campaignId: string, campaign: Campaign) =>
  campaign.contract_rev_id !== null
  || reader.get("SELECT 1 AS x FROM product_contract_revision WHERE campaign_id = ? AND status = 'accepted'", [campaignId]) !== undefined;

// ── черновик ───────────────────────────────────────────────────────────────────────────────────

/** Поля тела черновика, которые ложатся в `scope_json`. */
const SCOPE = { scenarios: z.array(filled).min(1), configurations: z.array(filled), delivery: filled, authority: filled };
const DraftScope = z.strictObject({ v: z.literal(1), ...SCOPE, change_request_id: filled.nullable() });
const DraftCall = z.object({
  ids: z.object({ id: filled }),
  input: z.strictObject({
    purpose: filled, ...SCOPE, exclusions: z.array(filled), acceptance: z.array(filled).min(1), change_request_id: filled.optional(),
  }),
});

/** Тело черновика из базы; `undefined` — порча (пусто, не JSON, не того вида): принятие отвечает `history_invalid`. */
function readScope(stored: string | null) {
  try {
    return DraftScope.safeParse(JSON.parse(stored ?? "null")).data;
  } catch {
    return undefined;
  }
}

/** Строка 3 для черновика: запрос изменения и занятый идентификатор ревизии — той же кампании. */
function draftOwned(reader: SqlReader, campaignId: string, changeRequest: string | null, taken: Revision | undefined) {
  if (taken && taken.campaign_id !== campaignId) return false;
  return changeRequest === null
    || reader.get("SELECT 1 AS x FROM change_request WHERE id = ? AND campaign_id = ?", [changeRequest, campaignId]) !== undefined;
}

/** Строки 6–7. */
function draftBlocked(reader: SqlReader, campaignId: string, campaign: Campaign, changeRequest: string | null): Refusal | undefined {
  if (reader.get("SELECT 1 AS x FROM product_contract_revision WHERE campaign_id = ? AND status = 'draft'", [campaignId])) return "draft_exists";
  return changeRequest === null && hasAccepted(reader, campaignId, campaign) ? "change_request_required" : undefined;
}

export function draftContract(tx: Tx, caller: Caller, ids: { readonly id: string }, input: unknown) {
  const call = parseCall(DraftCall, caller, { ids, input });
  if (!call) return refused("invalid_payload");
  const { id } = call.ids;
  const { purpose, scenarios, configurations, delivery, authority, exclusions, acceptance, change_request_id = null } = cleanerOf(tx)?.text(call.input) ?? call.input;
  const taken = readRevision(tx, id);
  const gate = enterCampaign(tx, caller, () => draftOwned(tx, caller.campaignId, change_request_id, taken));
  if (!gate.ok) return gate;
  const blocked = draftBlocked(tx, caller.campaignId, gate.value, change_request_id);
  if (blocked) return refused(blocked);
  // Занятый идентификатор здесь — только принятая либо заменённая ревизия: открытый черновик отсёк `draft_exists`.
  if (taken) return refused("immutable_revision");
  const number = nextRevision(tx, "product_contract_revision", caller.campaignId);
  if (!number) return refused("history_invalid");

  const campaignRev = gate.value.rev + 1;
  tx.updateByRev({ table: "campaign", key: { column: "id", value: caller.campaignId }, rev: gate.value.rev, set: { updated_at: caller.now } });
  tx.run(
    `INSERT INTO product_contract_revision (id, campaign_id, rev_no, purpose, scope_json, exclusions_json, acceptance_json, status,
      created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
    [id, caller.campaignId, number.revNo, purpose,
      JSON.stringify({ v: 1, scenarios, configurations, delivery, authority, change_request_id }),
      JSON.stringify(exclusions), JSON.stringify(acceptance), caller.now, caller.now, caller.actor.id],
  );
  appendEvent(tx, eventOf(caller, "contract.drafted", [
    { type: "campaign", id: caller.campaignId, rev: campaignRev }, { type: "product_contract_revision", id, rev: number.revNo },
  ], { revision_id: id, rev_no: number.revNo, previous_id: number.previousId }));
  return succeeded({ revisionId: id, revNo: number.revNo, previousId: number.previousId, campaignRev });
}

// ── принятие исходного контракта ───────────────────────────────────────────────────────────────

const AcceptCall = z.object({
  ids: z.object({ decisionId: filled, planRevisionId: filled }),
  input: z.strictObject({ draft_id: filled, basis: filled }),
});

const activeRequirements = (reader: SqlReader, draftId: string) =>
  reader.all<{ id: string; code: string; text: string }>(
    "SELECT id, code, text FROM requirement WHERE contract_rev_id = ? AND status = 'active' ORDER BY id", [draftId]);

type AcceptanceIds = { readonly decisionId: string; readonly planRevisionId: string };

export function acceptContract(tx: Tx, caller: Caller, ids: AcceptanceIds, input: unknown) {
  return acceptInitial(tx, caller, ids, input, false);
}

/** Делегирование действует лишь для уже взятой фоновой работы с закреплённой привязкой. */
export function acceptMapRefreshContract(tx: Tx, caller: Caller, ids: AcceptanceIds, input: unknown) {
  const project = tx.get<{ id: string | null }>("SELECT project_id AS id FROM campaign WHERE id=?", [caller.campaignId])?.id;
  const options = readIntroductionOptions(tx, caller.campaignId);
  if (caller.actor.kind !== "system" || project == null || options?.refresh !== true || !options.map || options.review
    || options.bindingId === undefined || !ownsMapRefresh(tx, project, caller.campaignId)) return refused("owner_required");
  return acceptInitial(tx, caller, ids, input, true);
}

function acceptInitial(tx: Tx, caller: Caller, ids: AcceptanceIds, input: unknown, delegated: boolean) {
  const call = parseCall(AcceptCall, caller, { ids, input });
  if (!call) return refused("invalid_payload");
  const { decisionId, planRevisionId } = call.ids;
  const { draft_id, basis } = cleanerOf(tx)?.text(call.input) ?? call.input;
  const draft = readRevision(tx, draft_id);
  const gate = enterCampaign(tx, caller, () => draft?.campaign_id === caller.campaignId);
  if (!gate.ok) return gate;
  const authorizedBy = caller.actor.kind;
  if (!delegated && authorizedBy !== OWNER_KIND) return refused("owner_required");
  if (draft?.status !== "draft") return refused("immutable_revision");
  // Применение поверх принятого — изменение плана (P5-05).
  if (hasAccepted(tx, caller.campaignId, gate.value)) return refused("change_request_required");
  const contracts = nextRevision(tx, "product_contract_revision", caller.campaignId);
  const plan = nextRevision(tx, "plan_revision", caller.campaignId);
  const scope = readScope(draft.scope_json);
  if (!contracts || !plan || !scope) return refused("history_invalid");

  const requirements = activeRequirements(tx, draft_id);
  const diff = planDiff(null, draft_id, [], requirements.map((requirement) => requirement.id));
  const campaignRev = gate.value.rev + 1;
  tx.updateByRev({
    table: "campaign", key: { column: "id", value: caller.campaignId }, rev: gate.value.rev,
    set: { contract_rev_id: draft_id, updated_at: caller.now },
  });
  tx.run(
    `INSERT INTO decision (id, campaign_id, kind, subject_json, basis, authorized_by, affected_json, decided_at, created_at, updated_at, created_by)
      VALUES (?, ?, 'contract_accept', ?, ?, ?, ?, ?, ?, ?, ?)`,
    [decisionId, caller.campaignId, JSON.stringify({ draft_id }), basis, authorizedBy, JSON.stringify([draft_id]),
      caller.now, caller.now, caller.now, caller.actor.id],
  );
  // Снимок требований на момент принятия: дальше принятая ревизия не меняется.
  tx.run(
    "UPDATE product_contract_revision SET status = 'accepted', accepted_by_decision_id = ?, scope_json = ?, updated_at = ? WHERE id = ?",
    [decisionId, JSON.stringify({ ...scope, requirements }), caller.now, draft_id],
  );
  tx.run(
    "INSERT INTO plan_revision (id, campaign_id, rev_no, change_request_id, diff_json, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [planRevisionId, caller.campaignId, plan.revNo, scope.change_request_id, JSON.stringify(diff), caller.now, caller.now, caller.actor.id],
  );
  appendEvent(tx, eventOf(caller, "contract.accepted", [
    { type: "campaign", id: caller.campaignId, rev: campaignRev }, { type: "product_contract_revision", id: draft_id, rev: draft.rev_no },
    { type: "decision", id: decisionId, rev: 1 }, { type: "plan_revision", id: planRevisionId, rev: plan.revNo },
  ], {
    revision_id: draft_id, decision_id: decisionId, plan_revision_id: planRevisionId, plan_rev_no: plan.revNo,
    previous_plan_revision_id: plan.previousId, change_request_id: scope.change_request_id,
  }));
  return succeeded({
    revisionId: draft_id, decisionId, planRevisionId, planRevNo: plan.revNo, previousPlanRevisionId: plan.previousId, campaignRev,
  });
}
