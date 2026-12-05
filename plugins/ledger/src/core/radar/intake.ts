// What the researcher's tool accepts from a batch: a finding needs one source on an allowed domain (others are
// dropped), its links are stored canonical with the identifier read from the official link, a known change moves only
// forward, another publication of a known change in the same status (a corrección de errores) joins it, and the same
// publication is never stored twice — neither against the owner's findings nor against the proposals of the run.
import type { LegalState, Proposal, SubmittedFinding } from "./model.ts";
import { allowedSourceUrl, canonicalUrl, fingerprintOf, publicationOf } from "./sources.ts";
import { canTransition, legalText } from "./status.ts";

export type KnownFinding = { id: string; fingerprints: readonly string[]; legal: LegalState };
export type PendingProposal = { findingId: string | null; fingerprints: readonly string[]; legal: LegalState };
export type Screened = {
  accepted: { index: number; findingId: string | null; relation: Proposal["relation"]; finding: SubmittedFinding; fingerprints: string[] }[];
  rejected: { index: number; title: string; reason: string }[];
  duplicates: number[];
  droppedSources: number;
};

const overlap = (a: readonly string[], b: readonly string[]) => a.some(item => b.includes(item));
const sameLegal = (a: LegalState, b: LegalState) => a.status === b.status && a.provisional === b.provisional;

export function screenFindings(batch: readonly SubmittedFinding[], known: readonly KnownFinding[], waiting: readonly PendingProposal[],
  domains: readonly string[]): Screened {
  const result: Screened = { accepted: [], rejected: [], duplicates: [], droppedSources: 0 };
  const pending: PendingProposal[] = [...waiting];
  batch.forEach((item, index) => {
    const allowed = item.sources.filter(source => allowedSourceUrl(source.url, domains));
    if (!allowed.length) {
      result.rejected.push({ index, title: item.title, reason: "Нет источника на разрешённом домене." });
      return;
    }
    // Sources of a kept finding that are not on an allowed domain: never shown to the owner.
    result.droppedSources += item.sources.length - allowed.length;
    const seen = new Set<string>();
    const key = (source: { url: string }) => fingerprintOf(source) ?? `link:${canonicalUrl(source.url)}`;
    const sources = allowed.map(source => ({ ...source, url: canonicalUrl(source.url),
      publicationId: publicationOf(source.url)?.id ?? source.publicationId }))
      .filter(source => !seen.has(key(source)) && Boolean(seen.add(key(source))));
    // Only publications of the change identify it; the consolidated text of the law is «what changes».
    const fingerprints = sources.flatMap(source => fingerprintOf(source) ?? []);
    if (!fingerprints.length) {
      result.rejected.push({ index, title: item.title, reason: "Нужна публикация изменения, а не консолидированный текст закона." });
      return;
    }
    const legal = { status: item.legal.status, provisional: item.legal.status === "in_force" && item.legal.provisional };
    const continues = item.continues?.trim().toLowerCase() ?? null;
    const target = known.find(row => (continues !== null && row.fingerprints.includes(continues)) || overlap(row.fingerprints, fingerprints));
    if (pending.some(row => overlap(row.fingerprints, fingerprints) || (target && row.findingId === target.id && sameLegal(row.legal, legal)))) {
      result.duplicates.push(index);
      return;
    }
    let relation: Proposal["relation"] = target ? "transition" : "new";
    if (target && !canTransition(target.legal, legal)) {
      const fresh = fingerprints.filter(print => !target.fingerprints.includes(print));
      if (sameLegal(target.legal, legal) && !fresh.length) {
        result.duplicates.push(index);
        return;
      }
      if (!sameLegal(target.legal, legal)) {
        result.rejected.push({ index, title: item.title, reason: `Недопустимый переход статуса: ${legalText(target.legal)} → ${legalText(legal)}.` });
        return;
      }
      relation = "related";
    }
    const finding: SubmittedFinding = { ...item, sources, legal: { ...item.legal, provisional: legal.provisional },
      impact: legal.status === "bill" ? { ...item.impact, minor: null } : item.impact };
    pending.push({ findingId: target?.id ?? null, fingerprints, legal });
    result.accepted.push({ index, findingId: target?.id ?? null, relation, finding, fingerprints });
  });
  return result;
}
