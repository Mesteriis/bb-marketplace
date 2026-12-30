// Координатор штаба: модель coordinator_session (P3D-06; ADR-0003 §8; R10-01…R10-03; A13).
// Чистые правила без хранилища и времени: каждая функция принимает снимок кампании и возвращает новый снимок либо отказ.
// Гарантию «один активный на кампанию» и уникальность generation даёт частичный индекс схемы; адаптер хранилища
// переводит отказ индекса в код отказа домена (гонка двух создателей из одного снимка).
// Поколения только растут: действующий координатор — сессия с наибольшим generation, и только если она active или failed.

export type CoordinatorState = "active" | "retired" | "failed";

export interface CoordinatorSession {
  readonly id: string;
  readonly campaignId: string;
  readonly generation: number;
  readonly state: CoordinatorState;
  readonly threadNodeId: string;
  readonly threadId: string;
  readonly retiredReason: string | null;
}

/** Кампания в части штаба: связь с главным тредом (через сессии) и очереди, которые переживают смену координатора. */
export interface CampaignCoordination {
  readonly id: string;
  readonly sessions: readonly CoordinatorSession[];
  readonly decisionIds: readonly string[];
  readonly questionIds: readonly string[];
  readonly planRevisionId: string | null;
  readonly workerRefs: readonly string[];
  /** Стратегические команды, пришедшие при упавшем штабе: ждут решения, не исполняются. */
  readonly awaitingDecisionIds: readonly string[];
  /** Утверждённые исполнения: только они продолжаются при упавшем штабе. */
  readonly acceptedExecutionIds: readonly string[];
}

export interface ThreadRef {
  readonly threadNodeId: string;
  readonly threadId: string;
}

export interface CoordinatorCandidate extends ThreadRef {
  readonly id: string;
  readonly generation: number;
}

export type StoreReason = "unique_violation" | "generation_taken" | "predecessor_changed";
export type StoreResult = { readonly ok: true } | { readonly ok: false; readonly reason: StoreReason };

/**
 * Порт записи сессий. `replaceSession` атомарно уводит прежнего и записывает преемника (одна транзакция адаптера).
 * `expected` — прежний координатор как его видел снимок: адаптер уводит строку только если её состояние всё ещё `expected.state`.
 */
export interface CoordinatorStore {
  insertSession(row: CoordinatorSession): StoreResult;
  replaceSession(expected: CoordinatorSession, retired: CoordinatorSession, next: CoordinatorSession): StoreResult;
}

export type CoordinatorRejection =
  | "stale_generation"
  | "coordinator_already_active"
  | "predecessor_live"
  | "session_id_taken"
  | "no_active_coordinator"
  | "no_coordinator"
  | "invalid_reason"
  | "coordinator_failed"
  | "predecessor_changed";

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: CoordinatorRejection };

/** Стратегическая команда; исполнение несёт `executionId` — id утверждённого исполнения, которое она продолжает. */
export type CoordinatorCommand =
  | { readonly id: string; readonly generation: number; readonly kind: "strategic" }
  | { readonly id: string; readonly generation: number; readonly kind: "execution"; readonly executionId: string };

export type CommandOutcome = "executed" | "awaiting_decision" | "continue_approved";

export const maxGeneration = (campaign: CampaignCoordination): number =>
  campaign.sessions.reduce((max, s) => Math.max(max, s.generation), 0);

export const sessionIdTaken = (campaign: CampaignCoordination, id: string): boolean => campaign.sessions.some((s) => s.id === id);

/**
 * Действующий координатор: сессия с наибольшим generation, если она active или failed. Ушедшая (retired) сессия с наибольшим
 * поколением делает кампанию без действующего координатора: прежние поколения не возвращаются.
 */
export function currentSession(campaign: CampaignCoordination): CoordinatorSession | undefined {
  const newest = campaign.sessions.reduce<CoordinatorSession | undefined>(
    (best, s) => (best === undefined || s.generation > best.generation ? s : best),
    undefined,
  );
  return newest !== undefined && (newest.state === "active" || newest.state === "failed") ? newest : undefined;
}

export const withSessions = (campaign: CampaignCoordination, sessions: readonly CoordinatorSession[]): CampaignCoordination => ({ ...campaign, sessions });

export const fail = (code: CoordinatorRejection): { readonly ok: false; readonly code: CoordinatorRejection } => ({ ok: false, code });
export const succeedWith = <T>(value: T): { readonly ok: true; readonly value: T } => ({ ok: true, value });

/** Код отказа домена для отказа записи: индекс active — занятый слот, иначе занятое поколение. */
export const storeRejection = (reason: StoreReason): { readonly ok: false; readonly code: CoordinatorRejection } => {
  if (reason === "predecessor_changed") return fail("predecessor_changed");
  return fail(reason === "unique_violation" ? "coordinator_already_active" : "stale_generation");
};

/**
 * Новый активный координатор: id свободен, generation = max+1, действующего нет. Упавший или активный предшественник
 * блокирует активацию: его заменяет только смена координатора (succeed), которая уводит его в retired.
 */
export function activateCoordinator(campaign: CampaignCoordination, candidate: CoordinatorCandidate): Result<CampaignCoordination> {
  if (sessionIdTaken(campaign, candidate.id)) return fail("session_id_taken");
  if (candidate.generation !== maxGeneration(campaign) + 1) return fail("stale_generation");
  const live = currentSession(campaign);
  if (live !== undefined) return fail(live.state === "active" ? "coordinator_already_active" : "predecessor_live");
  const session: CoordinatorSession = {
    id: candidate.id,
    campaignId: campaign.id,
    generation: candidate.generation,
    state: "active",
    threadNodeId: candidate.threadNodeId,
    threadId: candidate.threadId,
    retiredReason: null,
  };
  return succeedWith(withSessions(campaign, [...campaign.sessions, session]));
}

/** Активация через хранилище: отказ индекса (вторая active в гонке из одного снимка) становится кодом домена. */
export function activateAndStore(store: CoordinatorStore, campaign: CampaignCoordination, candidate: CoordinatorCandidate): Result<CampaignCoordination> {
  const next = activateCoordinator(campaign, candidate);
  if (!next.ok) return next;
  const row = next.value.sessions[next.value.sessions.length - 1];
  const stored = store.insertSession(row);
  return stored.ok ? next : storeRejection(stored.reason);
}

/** Уход действующего координатора с причиной; пустая причина отклоняется. */
export function retireCoordinator(campaign: CampaignCoordination, reason: string): Result<CampaignCoordination> {
  if (reason.trim() === "") return fail("invalid_reason");
  const current = currentSession(campaign);
  if (current === undefined) return fail("no_active_coordinator");
  const sessions = campaign.sessions.map((s) => (s.id === current.id ? { ...s, state: "retired" as const, retiredReason: reason } : s));
  return succeedWith(withSessions(campaign, sessions));
}

/** Падение главного треда: активный переходит в failed; принятые исполнения и решения не меняются. */
export function failCoordinator(campaign: CampaignCoordination): Result<CampaignCoordination> {
  const active = campaign.sessions.find((s) => s.state === "active");
  if (active === undefined) return fail("no_active_coordinator");
  const sessions = campaign.sessions.map((s) => (s.id === active.id ? { ...s, state: "failed" as const } : s));
  return succeedWith(withSessions(campaign, sessions));
}

/** При упавшем штабе: утверждённое исполнение продолжается; стратегическая команда ждёт решения (без дублей); иное исполнение отклоняется. */
function routeWhileFailed(campaign: CampaignCoordination, command: CoordinatorCommand): Result<{ readonly campaign: CampaignCoordination; readonly outcome: CommandOutcome }> {
  if (command.kind === "execution") {
    return campaign.acceptedExecutionIds.includes(command.executionId) ? succeedWith({ campaign, outcome: "continue_approved" }) : fail("coordinator_failed");
  }
  if (campaign.awaitingDecisionIds.includes(command.id)) return succeedWith({ campaign, outcome: "awaiting_decision" });
  return succeedWith({ campaign: { ...campaign, awaitingDecisionIds: [...campaign.awaitingDecisionIds, command.id] }, outcome: "awaiting_decision" });
}

/**
 * Команда штаба принимается только от действующего координатора: generation должен совпадать с текущим (меньше или больше — отказ).
 */
export function routeCoordinatorCommand(
  campaign: CampaignCoordination,
  command: CoordinatorCommand,
): Result<{ readonly campaign: CampaignCoordination; readonly outcome: CommandOutcome }> {
  const current = currentSession(campaign);
  if (current === undefined) return fail("no_active_coordinator");
  if (command.generation !== current.generation) return fail("stale_generation");
  if (current.state === "active") return succeedWith({ campaign, outcome: "executed" });
  return routeWhileFailed(campaign, command);
}
