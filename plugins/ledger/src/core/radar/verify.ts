// The verifier's ruling on one proposal. A confirmation counts only with a source the verifier opened itself on an
// allowed domain, that says what the finding claims, and that is the finding's own publication (the same link or the
// same identifier read from an official link). A confirmed new change becomes a finding in the owner's queue; a
// confirmed transition moves the same finding (history grows, it returns to the queue, the owner's decisions and
// versions stay); a confirmed related publication joins the finding's sources and returns it to the queue.
import type { Finding, Proposal, Verdict } from "./model.ts";
import { allowedSourceUrl, fingerprintOf } from "./sources.ts";
import { canTransition } from "./status.ts";

export type VerdictOutcome = { proposal: Proposal; finding: Finding | null };

export function applyVerdict(current: Finding | null, proposal: Proposal, ruling: Verdict, domains: readonly string[], now: string,
  newId: string): VerdictOutcome {
  const backed = ruling.sources.some(source => source.opened && source.confirms && allowedSourceUrl(source.url, domains)
    && proposal.fingerprints.includes(fingerprintOf(source) ?? ""));
  if (ruling.verdict !== "confirmed" || !backed) {
    const reason = ruling.verdict === "confirmed" ? "Проверяющий не открыл первоисточник этой находки на разрешённом домене, который её подтверждает."
      : ruling.note || "Отклонено проверяющим.";
    return { proposal: { ...proposal, state: "rejected_by_verifier", verdict: ruling, reason }, finding: null };
  }
  const submitted = proposal.finding;
  const legal = { status: submitted.legal.status, provisional: submitted.legal.provisional };
  // The source of the status is the first publication of the change, never the consolidated text of the law.
  const publication = submitted.sources.find(source => fingerprintOf(source) !== null) ?? submitted.sources[0];
  const entry = { ...legal, since: submitted.legal.since, source: publication.url, at: now };
  const verified = { ...proposal, state: "verified" as const, verdict: ruling, reason: null };
  if (!current) {
    return { proposal: { ...verified, findingId: newId }, finding: {
      id: newId, kind: "law_change", topic: submitted.topic, title: submitted.title, summary: submitted.summary, sources: submitted.sources,
      effect: submitted.effect, impact: submitted.impact, fingerprints: proposal.fingerprints,
      legal: { ...legal, since: entry.since, source: entry.source, history: [entry] },
      state: "verified", snoozedUntil: null, versions: [], pushed: null, decisions: [], version: 1, createdAt: now, updatedAt: now,
    } };
  }
  const related = proposal.relation === "related";
  if (related ? current.legal.status !== legal.status || current.legal.provisional !== legal.provisional : !canTransition(current.legal, legal)) {
    return { proposal: { ...proposal, state: "unverified", verdict: ruling, reason: "Статус находки уже изменился: предложение не применено." }, finding: null };
  }
  const key = (source: { url: string }) => fingerprintOf(source) ?? `link:${source.url}`;
  const known = new Set(current.sources.map(key));
  const sources = [...current.sources, ...submitted.sources.filter(source => !known.has(key(source)))].slice(0, 32);
  const fingerprints = [...new Set([...current.fingerprints, ...proposal.fingerprints])].slice(0, 32);
  const base = { ...current, sources, fingerprints, state: "verified" as const, snoozedUntil: null, version: current.version + 1, updatedAt: now };
  if (related) return { proposal: { ...verified, findingId: current.id }, finding: base };
  return { proposal: { ...verified, findingId: current.id }, finding: {
    ...base, title: submitted.title, summary: submitted.summary, effect: submitted.effect, impact: submitted.impact,
    legal: { ...legal, since: entry.since, source: entry.source, history: [...current.legal.history, entry] },
  } };
}
