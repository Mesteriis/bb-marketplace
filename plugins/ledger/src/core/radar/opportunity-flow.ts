// The way of an opportunity: what the researcher's tool accepts (an allowed source with a publication, a readable form of
// every condition, an open window; one programme and one period is one opportunity — also against the ones the owner
// declined — and a new period of a known programme is a new one linked to the last), the verifier's ruling (the first
// source and every condition), where the owner sees it (a passed window moves it to «missed» by reading, nothing is
// written) and when it is urgent.
import { conditionError, type ConditionStatus } from "./match.ts";
import type { Opportunity, OpportunityProposal, OpportunityState, OpportunityVerdict, SubmittedOpportunity } from "./opportunity.ts";
import { addMonths, currentWindow, expectedEnd, plausibleMonths, recheckDue } from "./opportunity-window.ts";
import { allowedSourceUrl, canonicalUrl, fingerprintOf, publicationOf } from "./sources.ts";

/** The programme's name as an identity: lowercase, no diacritics, words only. */
export const programKey = (program: string) => program.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 160) || "-";

/** `declinedForever` — the owner said the programme does not fit at all: no period of it returns. */
export type KnownOpportunity = { id: string; programKey: string; period: string; fingerprints: readonly string[]; declinedForever?: boolean };
export type ScreenedOpportunities = {
  accepted: { index: number; previous: string | null; programKey: string; fingerprints: string[]; opportunity: SubmittedOpportunity }[];
  rejected: { index: number; title: string; reason: string }[];
  duplicates: number[];
  /** Sources and filing links of kept opportunities that are not on an allowed domain: never shown. */
  droppedSources: number;
};

const overlap = (a: readonly string[], b: readonly string[]) => a.some(item => b.includes(item));

/** `known` — the owner's opportunities, newest first (declined ones too); `waiting` — the proposals of this run. */
export function screenOpportunities(batch: readonly SubmittedOpportunity[], known: readonly KnownOpportunity[], waiting: readonly KnownOpportunity[],
  domains: readonly string[], today: string): ScreenedOpportunities {
  const result: ScreenedOpportunities = { accepted: [], rejected: [], duplicates: [], droppedSources: 0 };
  const pending = [...waiting];
  batch.forEach((item, index) => {
    const reject = (reason: string) => result.rejected.push({ index, title: item.title, reason });
    const allowed = item.sources.filter(source => allowedSourceUrl(source.url, domains));
    if (!allowed.length) return reject("Нет источника на разрешённом домене.");
    const seen = new Set<string>();
    const key = (source: { url: string }) => fingerprintOf(source) ?? `link:${canonicalUrl(source.url)}`;
    const sources = allowed.map(source => ({ ...source, url: canonicalUrl(source.url), publicationId: publicationOf(source.url)?.id ?? source.publicationId }))
      .filter(source => !seen.has(key(source)) && Boolean(seen.add(key(source))));
    const fingerprints = sources.flatMap(source => fingerprintOf(source) ?? []);
    if (!fingerprints.length) return reject("Нужна публикация программы (bases, convocatoria), а не консолидированный текст закона.");
    const broken = item.conditions.map(conditionError).find(error => error !== null);
    if (broken) return reject(broken);
    const { from, until } = item.window;
    if (from && until && until < from) return reject("Окно подачи: конец раньше начала.");
    // A programme that fits but whose window of this period has closed comes with the window expected next (R3): it
    // goes to «missed» and returns before that window opens; a one-off programme comes without one. Ledger checks that
    // the windows are plausible: the closed one at most 24 months old, the next one after it and within 24 months.
    const next = item.nextWindow;
    if (until && until < addMonths(today, -plausibleMonths)) return reject("Окно подачи закрыто больше 24 месяцев назад.");
    if (next && next.until !== null && next.until < next.from) return reject("Ожидаемое следующее окно: конец раньше начала.");
    if (next && until && next.from < until) return reject("Ожидаемое следующее окно начинается раньше конца закрытого окна.");
    if (next && until && next.from > addMonths(until, plausibleMonths)) return reject("Ожидаемое следующее окно начинается позже чем через 24 месяца после закрытого.");
    if (until && until < today && next && expectedEnd(next) < today) return reject("Окно подачи и ожидаемое следующее окно уже прошли.");
    const program = programKey(item.program);
    const same = (row: KnownOpportunity) => row.period === item.period && (row.programKey === program || overlap(row.fingerprints, fingerprints));
    const refused = (row: KnownOpportunity) => row.declinedForever === true && row.programKey === program;
    if (known.some(same) || known.some(refused) || pending.some(same)) {
      result.duplicates.push(index);
      return;
    }
    const continues = item.continues?.trim().toLowerCase() ?? null;
    const previous = known.find(row => row.programKey === program || (continues !== null && row.fingerprints.includes(continues)))?.id ?? null;
    const applyUrl = item.applyUrl && allowedSourceUrl(item.applyUrl, domains) ? canonicalUrl(item.applyUrl) : null;
    result.droppedSources += item.sources.length - allowed.length + (item.applyUrl && !applyUrl ? 1 : 0);
    pending.push({ id: `pending-${index}`, programKey: program, period: item.period, fingerprints });
    result.accepted.push({ index, previous, programKey: program, fingerprints, opportunity: { ...item, sources, applyUrl } });
  });
  return result;
}

export type OpportunityOutcome = { proposal: OpportunityProposal; opportunity: Opportunity | null };

/** Confirmed only with an opened, confirming first source of this proposal on an allowed domain and every condition
 * confirmed by the verifier. */
export function applyOpportunityVerdict(proposal: OpportunityProposal, ruling: OpportunityVerdict, domains: readonly string[], now: string,
  newId: string): OpportunityOutcome {
  const backed = ruling.sources.some(source => source.opened && source.confirms && allowedSourceUrl(source.url, domains)
    && proposal.fingerprints.includes(fingerprintOf(source) ?? ""));
  const unconfirmed = proposal.opportunity.conditions.flatMap((_, index) =>
    ruling.conditions.some(row => row.index === index && row.confirms) ? [] : [`№${index + 1}`]);
  if (ruling.verdict !== "confirmed" || !backed || unconfirmed.length) {
    const reason = ruling.verdict !== "confirmed" ? ruling.note || "Отклонено проверяющим."
      : !backed ? "Проверяющий не открыл первоисточник этой программы на разрешённом домене, который её подтверждает."
        : `Проверяющий не подтвердил условия: ${unconfirmed.join(", ")}.`;
    return { proposal: { ...proposal, state: "rejected_by_verifier", verdict: ruling, reason }, opportunity: null };
  }
  const { continues: _continues, ...submitted } = proposal.opportunity;
  // «Announced» is the verifier's word with the announcement's link on an allowed domain; the researcher's is never taken.
  const announcement = ruling.nextWindowAnnounced && allowedSourceUrl(ruling.nextWindowAnnounced.url, domains) ? canonicalUrl(ruling.nextWindowAnnounced.url) : null;
  const nextWindow = submitted.nextWindow ? { ...submitted.nextWindow, estimated: announcement === null } : null;
  return {
    proposal: { ...proposal, state: "verified", verdict: ruling, reason: null, opportunityId: newId },
    opportunity: { ...submitted, nextWindow, nextWindowSource: nextWindow ? announcement : null, filedFor: null, id: newId, programKey: proposal.programKey, fingerprints: proposal.fingerprints, previous: proposal.previous,
      state: "verified", snoozedUntil: null, dismissal: null, filedOn: null,
      missingConditions: ruling.conditionsComplete === false ? ruling.missingConditions?.length ? ruling.missingConditions : ["проверяющий не назвал, какие"] : [],
      checklist: submitted.documents.map(() => false), pushed: null, decisions: [],
      version: 1, createdAt: now, updatedAt: now },
  };
}

export type OpportunityPlace = "queue" | "in_progress" | "missed" | "decided";

/** Where the owner sees it today: a passed window not filed is «missed» — until 30 days before the expected next window,
 * when it returns to recheck (`superseded` — a newer opportunity of the programme is already found: it stays missed); a
 * snooze past its day is back in the queue. */
export function opportunityPlace(row: Pick<Opportunity, "state" | "snoozedUntil" | "window" | "nextWindow">, today: string, superseded = false): OpportunityPlace {
  if (row.state === "filed" || row.state === "dismissed") return "decided";
  if (row.window.until !== null && row.window.until < today && (superseded || !recheckDue(row, today))) return "missed";
  if (row.state === "in_progress") return "in_progress";
  if (row.state === "snoozed" && (row.snoozedUntil === null || row.snoozedUntil > today)) return "decided";
  return "queue";
}

export type OpportunityAction = "take" | "dismiss" | "snooze" | "filed" | "reopen";
export const opportunityActionLabels: Record<OpportunityAction, string> = { take: "Беру в работу", dismiss: "Не подходит", snooze: "Отложить",
  filed: "Подано", reopen: "Вернуть в очередь" };

export function opportunityActions(row: Pick<Opportunity, "state" | "snoozedUntil" | "window" | "nextWindow">, today: string, superseded = false):
  OpportunityAction[] {
  switch (opportunityPlace(row, today, superseded)) {
    case "queue": return ["take", "dismiss", "snooze"];
    case "in_progress": return ["filed", "dismiss"];
    // Taken in work, it may still be marked filed after the window (with its day).
    case "missed": return row.state === "in_progress" ? ["filed"] : [];
    case "decided": return row.state === "filed" ? [] : ["reopen"];
  }
}

/** The state each action leads to. */
export const actionState: Record<OpportunityAction, OpportunityState> = { take: "in_progress", dismiss: "dismissed", snooze: "snoozed", filed: "filed",
  reopen: "verified" };

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
export const sameWindow = (a: Opportunity["window"] | null, b: Opportunity["window"]) => a !== null && a.from === b.from && a.until === b.until;

/** Urgent: in the queue or in work, no condition unmet, not pushed for this window, and the window opens within
 * `openingDays` or closes within `urgentDays`. The window is the current one: the expected next while it is due (R3). */
export function urgentOpportunity(row: Opportunity, match: ConditionStatus, today: string, settings: { urgentDays: number; openingDays: number },
  superseded = false): "opens" | "closes" | null {
  const place = opportunityPlace(row, today, superseded);
  const window = currentWindow(row, today);
  if ((place !== "queue" && place !== "in_progress") || match === "unmet" || sameWindow(row.pushed, window)) return null;
  const { from, until } = window;
  if (from !== null && from > today) return daysBetween(today, from) <= settings.openingDays ? "opens" : null;
  if (until !== null) return daysBetween(today, until) <= settings.urgentDays ? "closes" : null;
  return null;
}
