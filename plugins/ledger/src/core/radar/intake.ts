// What the researcher's tool accepts from a batch: a finding needs one source on an allowed domain (others are
// dropped), a known change moves only forward, and the same publication is never stored twice — neither against the
// owner's findings nor against the proposals already waiting in the run.
import type { LegalState, SubmittedFinding } from "./model.ts";
import { allowedSourceUrl, fingerprintOf } from "./sources.ts";
import { canTransition, legalText } from "./status.ts";

export type KnownFinding = { id: string; fingerprints: readonly string[]; legal: LegalState };
export type PendingProposal = { findingId: string | null; fingerprints: readonly string[]; legal: LegalState };
export type Screened = {
  accepted: { index: number; findingId: string | null; finding: SubmittedFinding; fingerprints: string[] }[];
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
    const sources = item.sources.filter(source => allowedSourceUrl(source.url, domains));
    if (!sources.length) {
      result.rejected.push({ index, title: item.title, reason: "Нет источника на разрешённом домене." });
      return;
    }
    // Sources of a kept finding that are not on an allowed domain: never shown to the owner.
    result.droppedSources += item.sources.length - sources.length;
    const fingerprints = [...new Set(sources.map(fingerprintOf))];
    const legal = { status: item.legal.status, provisional: item.legal.status === "in_force" && item.legal.provisional };
    const target = known.find(row => (item.continues !== null && row.fingerprints.includes(item.continues.trim().toLowerCase()))
      || overlap(row.fingerprints, fingerprints));
    if (pending.some(row => overlap(row.fingerprints, fingerprints) || (target && row.findingId === target.id && sameLegal(row.legal, legal)))) {
      result.duplicates.push(index);
      return;
    }
    if (target && !canTransition(target.legal, legal)) {
      if (sameLegal(target.legal, legal) && fingerprints.every(print => target.fingerprints.includes(print))) result.duplicates.push(index);
      else result.rejected.push({ index, title: item.title, reason: `Недопустимый переход статуса: ${legalText(target.legal)} → ${legalText(legal)}.` });
      return;
    }
    const finding: SubmittedFinding = { ...item, sources, legal: { ...item.legal, provisional: legal.provisional },
      impact: legal.status === "bill" ? { ...item.impact, minor: null } : item.impact };
    pending.push({ findingId: target?.id ?? null, fingerprints, legal });
    result.accepted.push({ index, findingId: target?.id ?? null, finding, fingerprints });
  });
  return result;
}
