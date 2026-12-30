// Смена координатора штаба (P3D-06; ADR-0003 §8; R10-03; A13): преемник получает generation = max+1,
// действующий (упавший или заменяемый) уходит в retired, решения, вопросы, план, ссылки на работников и очереди сохраняются.
import {
  currentSession,
  fail,
  maxGeneration,
  sessionIdTaken,
  storeRejection,
  succeedWith,
  withSessions,
  type CampaignCoordination,
  type CoordinatorSession,
  type CoordinatorStore,
  type Result,
  type ThreadRef,
} from "./session.ts";

export interface SuccessorCandidate extends ThreadRef {
  readonly id: string;
}

/** Чистая смена: возвращает снимок, где прежний уже в retired, а преемник active. */
export function succeed(campaign: CampaignCoordination, successor: SuccessorCandidate): Result<CampaignCoordination> {
  const predecessor = currentSession(campaign);
  if (predecessor === undefined) return fail("no_coordinator");
  if (sessionIdTaken(campaign, successor.id)) return fail("session_id_taken");
  const reason = predecessor.state === "failed" ? "main_thread_failed" : "replaced";
  const retired: CoordinatorSession[] = campaign.sessions.map((s) =>
    s.id === predecessor.id ? { ...s, state: "retired" as const, retiredReason: reason } : s,
  );
  const next: CoordinatorSession = {
    id: successor.id,
    campaignId: campaign.id,
    generation: maxGeneration(campaign) + 1,
    state: "active",
    threadNodeId: successor.threadNodeId,
    threadId: successor.threadId,
    retiredReason: null,
  };
  return succeedWith(withSessions(campaign, [...retired, next]));
}

/** Смена через хранилище: прежний уходит и преемник записывается в одной транзакции адаптера. */
export function succeedAndStore(store: CoordinatorStore, campaign: CampaignCoordination, successor: SuccessorCandidate): Result<CampaignCoordination> {
  const predecessor = currentSession(campaign);
  const next = succeed(campaign, successor);
  if (!next.ok || predecessor === undefined) return next.ok ? fail("no_coordinator") : next;
  const retiredRow = next.value.sessions.find((s) => s.id === predecessor.id);
  const nextRow = next.value.sessions[next.value.sessions.length - 1];
  if (retiredRow === undefined) return fail("no_coordinator");
  const stored = store.replaceSession(predecessor, retiredRow, nextRow);
  return stored.ok ? next : storeRejection(stored.reason);
}
