// The verifier's ruling on one proposal. A confirmation counts only with a source it opened itself on an allowed
// domain that says what the finding claims. A confirmed new change becomes a finding in the owner's queue; a confirmed
// transition moves the same finding (history grows, the finding returns to the queue, the owner's decisions stay).
import type { Finding, Proposal, Verdict } from "./model.ts";
import { allowedSourceUrl, fingerprintOf } from "./sources.ts";
import { canTransition } from "./status.ts";

export type VerdictOutcome = { proposal: Proposal; finding: Finding | null };

export function applyVerdict(current: Finding | null, proposal: Proposal, ruling: Verdict, domains: readonly string[], now: string,
  newId: string): VerdictOutcome {
  const backed = ruling.sources.some(source => source.opened && source.confirms && allowedSourceUrl(source.url, domains));
  if (ruling.verdict !== "confirmed" || !backed) {
    const reason = ruling.verdict === "confirmed" ? "Проверяющий не открыл подтверждающий первоисточник на разрешённом домене." : ruling.note || "Отклонено проверяющим.";
    return { proposal: { ...proposal, state: "rejected_by_verifier", verdict: ruling, reason }, finding: null };
  }
  const submitted = proposal.finding;
  const legal = { status: submitted.legal.status, provisional: submitted.legal.provisional };
  const entry = { ...legal, since: submitted.legal.since, source: submitted.sources[0].url, at: now };
  const verified = { ...proposal, state: "verified" as const, verdict: ruling, reason: null };
  if (!current) {
    return { proposal: { ...verified, findingId: newId }, finding: {
      id: newId, kind: "law_change", topic: submitted.topic, title: submitted.title, summary: submitted.summary, sources: submitted.sources,
      effect: submitted.effect, impact: submitted.impact, fingerprints: proposal.fingerprints,
      legal: { ...legal, since: entry.since, source: entry.source, history: [entry] },
      state: "verified", snoozedUntil: null, ruleRef: null, decisions: [], version: 1, createdAt: now, updatedAt: now,
    } };
  }
  if (!canTransition(current.legal, legal)) {
    return { proposal: { ...proposal, state: "unverified", verdict: ruling, reason: "Статус находки уже изменился: переход не применён." }, finding: null };
  }
  const known = new Set(current.sources.map(fingerprintOf));
  const sources = [...current.sources, ...submitted.sources.filter(source => !known.has(fingerprintOf(source)))].slice(0, 32);
  return { proposal: { ...verified, findingId: current.id }, finding: {
    ...current, title: submitted.title, summary: submitted.summary, effect: submitted.effect, impact: submitted.impact, sources,
    fingerprints: [...new Set([...current.fingerprints, ...proposal.fingerprints])].slice(0, 32),
    legal: { ...legal, since: entry.since, source: entry.source, history: [...current.legal.history, entry] },
    state: "verified", snoozedUntil: null, version: current.version + 1, updatedAt: now,
  } };
}
