// Reading what an agent sends to the radar's tools. The tools are registered with a plain JSON Schema, so the arguments
// arrive here unchecked: the usual distortions are brought to type (`final` as "true"/"false", an array sent as a JSON
// string), the rest is checked by the strict schema, and every error names the field path and what was expected, in
// words an agent can act on. Which fields go together (findings with final, «no source access» with a real note) is
// decided here too.
import { errorsText, readBase, type Read } from "../agent-arguments.ts";
export { errorsText, maxErrorLength, readBase, type Read } from "../agent-arguments.ts";
import { findingsArguments, verdictsArguments } from "./contract.ts";
import type { SubmittedFinding, Verdict } from "./model.ts";

export type FindingsArguments = { kind: "findings"; requestId: string; final: boolean; findings: SubmittedFinding[] }
  | { kind: "no_source_access"; requestId: string; note: string };
export type VerdictsArguments = { kind: "verdicts"; requestId: string; final: boolean; verdicts: Verdict[] }
  | { kind: "no_source_access"; requestId: string; note: string };

/** «No source access» needs to say what is missing: a probe like "test" never closes a run. */
export const minNoteLength = 20;
/** Marks the call examples in the tasks: an example sent back as is is refused, never taken as a finding or verdict. */
export const exampleMarker = "ПРИМЕР ИЗ ЗАДАНИЯ";

const noteError = (list: string) => `note: опишите, каких инструментов нет (не короче ${minNoteLength} знаков). Если доступ был: ${
  list === "verdicts" ? "сдайте вердикты с final: true" : "сдайте находки или пустую пачку с final: true"}.`;

const notWithNoAccess = (field: string) => `${field}: при outcome "no_source_access" ${field === "final" ? "не передают"
  : field === "verdicts" ? "вердикты не сдают" : "находки не сдают"}`;
export const noteOnlyWithNoAccess = "note: передают только при outcome \"no_source_access\"";

export function noAccess(requestId: string, note: string | undefined, list: string, listed: boolean, final: boolean | undefined):
  Read<{ kind: "no_source_access"; requestId: string; note: string }> {
  const errors = [...listed ? [notWithNoAccess(list)] : [], ...final !== undefined ? [notWithNoAccess("final")] : []];
  if (errors.length) return { ok: false, error: errorsText(errors) };
  const text = note?.trim() ?? "";
  if (text.length < minNoteLength) return { ok: false, error: noteError(list) };
  return { ok: true, value: { kind: "no_source_access", requestId, note: text } };
}

export function readFindingsArguments(input: unknown): Read<FindingsArguments> {
  const base = readBase(findingsArguments, input, "findings");
  if (!base.ok) return base;
  const { requestId, outcome, findings, final, note } = base.value;
  if (outcome === "no_source_access") return noAccess(requestId, note, "findings", findings !== undefined, final);
  const errors = [
    ...findings === undefined ? ["findings: обязательное поле — массив находок (пустой, если изменений нет)"] : [],
    ...final === undefined ? ["final: обязательное поле — true или false"] : [],
    ...note !== undefined ? [noteOnlyWithNoAccess] : [],
  ];
  if (errors.length) return { ok: false, error: errorsText(errors) };
  const example = findings!.findIndex(row => row.title.includes(exampleMarker));
  if (example >= 0) return { ok: false, error: `findings[${example}]: это пример из задания — сдайте настоящие находки или пустую пачку с final: true.` };
  return { ok: true, value: { kind: "findings", requestId, final: final!, findings: findings! } };
}

export function readVerdictsArguments(input: unknown): Read<VerdictsArguments> {
  const base = readBase(verdictsArguments, input, "verdicts");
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
  if (example >= 0) return { ok: false, error: `verdicts[${example}]: это пример из задания — сдайте вердикты по настоящим находкам.` };
  return { ok: true, value: { kind: "verdicts", requestId, final: final!, verdicts: verdicts! } };
}
