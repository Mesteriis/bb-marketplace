import { ATTEMPT_TRANSITIONS } from "../domain/attempt-machine.ts";
import { allowsExecutor } from "../domain/executor-providers.ts";
import type { ExecutionState } from "../domain/vocab.ts";
import type { ModelCatalog } from "../ports/roster.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import { launchAttestedProviders } from "./team/team-limits.ts";
import type { ModelBody, RoleBody, StageBody, VersionBody } from "./view/pipeline-facts.ts";

interface Target extends ModelBody {
  readonly task_id: string;
  readonly kind: "work" | "conflict" | "verify";
  readonly assignment_id: string;
  readonly assignee_host_id: string;
  readonly role: string;
  readonly stage_key: string;
  readonly subject_task_id: string | null;
  readonly step: number | null;
  readonly round: number;
  readonly attempt_id: string | null;
  readonly attempt_state: ExecutionState | null;
  readonly dispatched: number;
  readonly pinned: string;
  readonly latest: string;
}

const WAITING = `SELECT c.task_id, c.kind, c.stage_key, c.subject_task_id, c.step, c.round, s.id AS assignment_id, s.assignee_host_id,
       src.role_id AS role, src.provider_id, src.model_id, a.id AS attempt_id, a.execution_state AS attempt_state,
       EXISTS (SELECT 1 FROM remote_dispatch WHERE attempt_id = a.id) AS dispatched,
       pinned.body_json AS pinned, latest.body_json AS latest
  FROM pipeline_card owner JOIN pipeline_run r ON r.campaign_id = owner.campaign_id
  JOIN pipeline p ON p.id = r.pipeline_id
  JOIN pipeline_version pinned ON pinned.pipeline_id = r.pipeline_id AND pinned.version = r.version
  JOIN pipeline_version latest ON latest.pipeline_id = p.id AND latest.version = p.head_version
  JOIN pipeline_card c ON c.task_id = coalesce(json_extract(owner.wait_params_json, '$.task'), owner.task_id)
    AND (c.task_id = owner.task_id OR (c.kind = 'verify' AND c.subject_task_id = owner.task_id AND c.round = owner.round))
  JOIN task t ON t.id = c.task_id AND t.campaign_id = r.campaign_id
  JOIN assignment s ON s.id = t.current_assignment_id AND s.task_id = t.id
  JOIN agent_profile_revision_source src ON src.revision_id = s.profile_revision_id
  LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id
 WHERE owner.campaign_id = ? AND owner.task_id = ? AND owner.asked_round = owner.round AND c.kind IN ('work', 'conflict', 'verify')
   AND owner.wait_reason = 'step_refused' AND json_extract(owner.wait_params_json, '$.code') = 'model_unavailable'
   AND r.state IN ('running', 'waiting_owner', 'paused') AND t.phase IN ('ready', 'work') AND s.assignee_host_id IS NOT NULL`;

export function retryTarget(reader: SqlReader, campaign: string, card: string): Target | undefined {
  const target = reader.get<Target>(WAITING, [campaign, card]);
  if (target === undefined) return undefined;
  const { attempt_state: state } = target;
  if (state === null || ATTEMPT_TRANSITIONS[state].length === 0) return target;
  return state === "queued" && target.dispatched === 0 ? target : undefined;
}

export const sameModel = (a: ModelBody, b: ModelBody): boolean =>
  a.provider_id === b.provider_id && a.model_id === b.model_id;

const stage = (body: string, key: string): StageBody | undefined =>
  (JSON.parse(body) as VersionBody).stages.find((one) => one.key === key);

const reviewers = (one: StageBody | undefined) => one?.verify?.filter((step) => step.kind === "agent") ?? [];

function latestSeat(target: Target, latest: StageBody | undefined): RoleBody | undefined {
  if (target.kind !== "verify") return latest?.roles?.find((one) => one.role === target.role);
  const seat = latest?.verify?.[target.step ?? -1];
  if (seat?.kind === "agent" && seat.role === target.role) return seat;
  const peers = reviewers(latest).filter((one) => one.role === target.role);
  return peers.length === 1 ? peers[0] : undefined;
}

function pairInLatest(target: Target): RoleBody | undefined {
  const preferred = latestSeat(target, stage(target.latest, target.stage_key));
  if (preferred !== undefined) return preferred;
  const { stages } = JSON.parse(target.latest) as VersionBody;
  const [first, ...others] = stages.flatMap((entry) => [...(entry.roles ?? []), ...reviewers(entry)])
    .filter((pair) => pair.role === target.role);
  return first !== undefined && others.every((one) => sameModel(first.model, one.model)) ? first : undefined;
}

function counterparts(reader: SqlReader, target: Target): ModelBody[] {
  return reader.all<ModelBody>(`SELECT src.provider_id, src.model_id FROM pipeline_card c
    JOIN task t ON t.id = c.task_id AND t.phase NOT IN ('cancelled', 'archived')
    JOIN assignment s ON s.id = t.current_assignment_id JOIN agent_profile_revision_source src ON src.revision_id = s.profile_revision_id
    WHERE (? = 'verify' AND c.task_id = ?) OR (? <> 'verify' AND c.kind = 'verify' AND c.subject_task_id = ? AND c.round = ?)`,
  [target.kind, target.subject_task_id, target.kind, target.task_id, target.round]);
}

function conflicts(reader: SqlReader, target: Target, pair: RoleBody): boolean {
  const pinned = stage(target.pinned, target.stage_key);
  const opposite = target.kind !== "verify" ? reviewers(pinned) : (pinned?.roles ?? []);
  return opposite.some((one) => sameModel(one.model, pair.model))
    || counterparts(reader, target).some((one) => sameModel(one, pair.model));
}

type Offer = { pair: RoleBody } | { refusal: "profile_unavailable" | "verifier_same_model" };

function catalogHas(catalog: ModelCatalog, model: ModelBody): boolean {
  return catalog.models.some((one) => one.providerId === model.provider_id && one.modelId === model.model_id);
}

export function retryOffer(reader: SqlReader, target: Target, catalog: ModelCatalog | null): Offer {
  const pair = pairInLatest(target);
  if (catalog === null || pair === undefined || catalog.unreadable.includes(target.provider_id) || catalogHas(catalog, target)) return { refusal: "profile_unavailable" };
  if (!catalogHas(catalog, pair.model) || catalog.unreadable.includes(pair.model.provider_id)) return { refusal: "profile_unavailable" };
  if (!allowsExecutor(pair.model.provider_id, launchAttestedProviders(reader))) return { refusal: "profile_unavailable" };
  if (conflicts(reader, target, pair)) return { refusal: "verifier_same_model" };
  return { pair };
}

export function modelOfferOf(reader: SqlReader, campaign: string, card: string, catalog: ModelCatalog | null) {
  const target = retryTarget(reader, campaign, card);
  if (target === undefined) return {};
  const offer = retryOffer(reader, target, catalog);
  return "pair" in offer ? { modelOffer: shownModel(offer.pair.model) } : { modelOfferRefusal: offer.refusal };
}

export const shownModel = ({ provider_id, model_id }: ModelBody) => ({ providerId: provider_id, modelId: model_id });
