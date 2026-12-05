// Reading what the opportunity agents send: the same reader as the watch's tools (distortions brought to type, errors
// with field paths, bounded), with the opportunity shapes. An example of the task sent back as is is refused.
import { errorsText, exampleMarker, noAccess, noteOnlyWithNoAccess, readBase, type Read } from "./arguments.ts";
import type { OpportunityVerdict, SubmittedOpportunity } from "./opportunity.ts";
import { opportunitiesArguments, opportunityVerdictsArguments } from "./opportunity-contract.ts";

export type OpportunitiesArguments = { kind: "opportunities"; requestId: string; final: boolean; opportunities: SubmittedOpportunity[] }
  | { kind: "no_source_access"; requestId: string; note: string };
export type OpportunityVerdictsArguments = { kind: "verdicts"; requestId: string; final: boolean; verdicts: OpportunityVerdict[] }
  | { kind: "no_source_access"; requestId: string; note: string };

export function readOpportunitiesArguments(input: unknown): Read<OpportunitiesArguments> {
  const base = readBase(opportunitiesArguments, input, "opportunities");
  if (!base.ok) return base;
  const { requestId, outcome, opportunities, final, note } = base.value;
  if (outcome === "no_source_access") return noAccess(requestId, note, "opportunities", opportunities !== undefined, final);
  const errors = [
    ...opportunities === undefined ? ["opportunities: обязательное поле — массив возможностей (пустой, если ничего не найдено)"] : [],
    ...final === undefined ? ["final: обязательное поле — true или false"] : [],
    ...note !== undefined ? [noteOnlyWithNoAccess] : [],
  ];
  if (errors.length) return { ok: false, error: errorsText(errors) };
  const example = opportunities!.findIndex(row => row.title.includes(exampleMarker));
  if (example >= 0) return { ok: false, error: `opportunities[${example}]: это пример из задания — сдайте настоящие возможности или пустую пачку с final: true.` };
  return { ok: true, value: { kind: "opportunities", requestId, final: final!, opportunities: opportunities! } };
}

export function readOpportunityVerdictsArguments(input: unknown): Read<OpportunityVerdictsArguments> {
  const base = readBase(opportunityVerdictsArguments, input, "verdicts");
  if (!base.ok) return base;
  const { requestId, outcome, verdicts, final, note } = base.value;
  if (outcome === "no_source_access") return noAccess(requestId, note, "verdicts", verdicts !== undefined, final);
  const errors = [
    ...verdicts === undefined ? ["verdicts: обязательное поле — массив вердиктов"] : [],
    ...final === undefined ? ["final: обязательное поле — true или false"] : [],
    ...note !== undefined ? [noteOnlyWithNoAccess] : [],
  ];
  if (errors.length) return { ok: false, error: errorsText(errors) };
  const example = verdicts!.findIndex(row => row.note.includes(exampleMarker));
  if (example >= 0) return { ok: false, error: `verdicts[${example}]: это пример из задания — сдайте вердикты по настоящим возможностям.` };
  return { ok: true, value: { kind: "verdicts", requestId, final: final!, verdicts: verdicts! } };
}
