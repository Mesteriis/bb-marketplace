import { expect, it } from "vitest";
import { validEvidenceInput, reaffirmedEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import * as q from "./index.ts";

const A = validEvidenceInput({ task_id: "ship", source_commit: "A" }) as q.EvidenceRecord;
const C = { ...A, assessed_candidate: "C" };
const c = { id: "check", task_id: "ship", version: 1, text: "boots once", mandatory: true, changed_by: null };
const link = { criterion_id: "check", criterion_version: 1, criterion_text: "boots once" };
const subject = { task_id: "ship", candidate_sha: "C", states: "current", live_pass: true, criterion: c } as const;
const task = { ...subject, criteria: [c], evidence: [{ record: C, covers: [link] }] };
const target = { candidate_sha: "C", task_ids: ["ship"] };
const f = { base_sha: "A", candidate_sha: "C", changed_paths: [] as string[], contract_rev_id: "contract-rev-7", env_fingerprint: "bb-1.2.3", test_version: "test-v5" };
const changed = { ...f, changed_paths: ["src/core/quality/x.ts"] };
const stale = { ...A, applicability: "needs_review" } as const;
const req = { reviewer: { id: "qa" }, taskAuthor: { id: "dev" }, reason: "только комментарий", at: 4000, facts: changed };
const ctx = { actor: req.reviewer, taskAuthor: req.taskAuthor, retired: [] };
const add = { op: "add", criterion: c } as const;
const removed = { id: "check", version: 1 };
const fail = (code: string) => ({ ok: false, error: { code } });
const unavailable = fail("snapshot_unavailable");
const no = (reason: string) => ({ applicable: false, reason });
const absent = { evidence_complete: false, missing: [] };
const missing = { evidence_complete: false, missing: ["check"] };
const release = (records: q.EvidenceRecord[]) => q.checkApplicabilityForRelease(records, target);
const boom = (): never => { throw new TypeError("ловушка"); };
type Probe = [string, object, (value: never) => unknown, unknown, access?: unknown, fake?: unknown];
const objects: Probe[] = [
  ["validateEvidence", A, x => q.validateEvidence(x), fail("invalid_evidence")],
  ["validateNewEvidence", A, x => q.validateNewEvidence(x), fail("invalid_evidence")],
  ["checkSimulation", A, x => q.checkSimulation(x, "К", "record"), fail("invalid_evidence")],
  ["assessApplicability E", A, x => q.assessApplicability(x, f), unavailable],
  ["assessApplicability F", f, x => q.assessApplicability(A, x), unavailable],
  ["reassess E", A, x => q.reassess(x, f), unavailable],
  ["reassess F", f, x => q.reassess(A, x), unavailable],
  ["markNeedsReview", { record: A, facts: f }, x => q.markNeedsReview([x]), unavailable],
  ["reaffirm E", stale, x => q.reaffirm(x, req), unavailable],
  ["reaffirm R", req, x => q.reaffirm(stale, x), unavailable],
  ["supersede", A, x => q.supersede(x, "ev-2"), fail("invalid_evidence")],
  ["release", target, x => q.checkApplicabilityForRelease([C], x), unavailable],
  ["applyCriterionChange X", add, x => q.applyCriterionChange([], x, ctx), fail("invalid_criterion"), unavailable],
  ["applyCriterionChange H", ctx, x => q.applyCriterionChange([], add, x), unavailable],
  ["decideProof E", C, x => q.decideProof(x, [link], subject), no("record_invalid")],
  ["decideProof S", subject, x => q.decideProof(C, [link], x), no("subject_invalid")],
  ["criterionVerdict T", task, x => q.criterionVerdict(x, c), no("subject_invalid")],
  ["criterionVerdict C", c, x => q.criterionVerdict(task, x), no("subject_invalid")],
  ["missingEvidence", task, x => q.missingEvidence(x), []],
  ["evidenceComplete", task, x => q.evidenceComplete(x), false],
  ["projection", task, x => q.evidenceCompleteProjection(x), absent],
];
const arrays: Probe[] = [
  ["kinds", ["log"], x => q.checkProofSufficiency("no_rerun", x), fail("insufficient_check_type")],
  ["assessment", changed.changed_paths, x => q.assessApplicability(A, { ...f, changed_paths: x }), unavailable],
  ["reassessment", changed.changed_paths, x => q.reassess(A, { ...f, changed_paths: x }), unavailable],
  ["batch", [{ record: A, facts: f }], x => q.markNeedsReview(x), unavailable],
  ["reaffirm", changed.changed_paths, x => q.reaffirm(stale, { ...req, facts: { ...f, changed_paths: x } }), fail("invalid_reaffirmation"), unavailable],
  ["batch changed_paths", changed.changed_paths, x => q.markNeedsReview([{ record: A, facts: { ...f, changed_paths: x } }]), unavailable],
  ["records", [C], x => release(x), { ok: false, error: { code: "release_evidence_not_current", fields: ["#0"] } }, unavailable, unavailable],
  ["task_ids", ["ship"], x => q.checkApplicabilityForRelease([C], { ...target, task_ids: x }), unavailable],
  ["active", [c], x => q.applyCriterionChange(x, { op: "edit", id: "check" }, ctx), unavailable],
  ["retired", [removed], x => q.applyCriterionChange([], add, { ...ctx, retired: x }), unavailable],
  ["coverage", [link], x => q.decideProof(C, x, subject), no("criterion_mismatch")],
  ["criterionVerdict", [c], x => q.criterionVerdict({ ...task, criteria: x }, c), no("subject_invalid")],
  ["missingEvidence", task.evidence, x => q.missingEvidence({ ...task, evidence: x }), ["check"]],
  ["evidenceComplete", [c], x => q.evidenceComplete({ ...task, criteria: x }), false],
  ["projection", task.evidence, x => q.evidenceCompleteProjection({ ...task, evidence: x }), missing],
  ["blockerEvidence", [C], x => q.blockerSatisfied("blocks", "ship", "C", x), "unresolved"],
];
const recordCalls: [string, q.EvidenceRecord, (r: q.EvidenceRecord) => unknown, unknown][] = [
  ["validateEvidence", A, q.validateEvidence, fail("invalid_evidence")],
  ["validateNewEvidence", A, q.validateNewEvidence, fail("invalid_evidence")],
  ["checkSimulation", A, r => q.checkSimulation(r, "К", "record"), fail("invalid_evidence")],
  ["assessApplicability", A, r => q.assessApplicability(r, f), unavailable],
  ["reassess", A, r => q.reassess(r, f), unavailable],
  ["markNeedsReview", A, r => q.markNeedsReview([{ record: r, facts: f }]), unavailable],
  ["reaffirm", stale, r => q.reaffirm(r, req), unavailable],
  ["supersede", A, r => q.supersede(r, "ev-2"), fail("invalid_evidence")],
  ["release", C, r => release([r]), fail("release_evidence_not_current")],
  ["decideProof", C, r => q.decideProof(r, [link], subject), no("record_invalid")],
  ["blockerSatisfied", C, r => q.blockerSatisfied("blocks", "ship", "C", [r]), "unresolved"],
];
const viewCalls: [string, (view: q.TaskEvidenceView) => unknown, unknown][] = [
  ["criterionVerdict", t => q.criterionVerdict(t, c), no("record_invalid")],
  ["missingEvidence", q.missingEvidence, ["check"]],
  ["evidenceComplete", q.evidenceComplete, false],
  ["projection", q.evidenceCompleteProjection, missing],
];
for (const [name, run, expected] of viewCalls) {
  recordCalls.push([name, C, r => run({ ...task, evidence: [{ record: r, covers: [link] }] }), expected]);
  const verdict = name === "criterionVerdict";
  const noList = name === "missingEvidence" ? [] : absent;
  arrays.push(
    [name + ".criteria", [c], x => run({ ...task, criteria: x }), verdict ? no("subject_invalid") : name === "evidenceComplete" ? false : noList],
    [name + ".evidence", task.evidence, x => run({ ...task, evidence: x }), verdict ? { applicable: false } : expected],
    [name + ".covers", [link], x => run({ ...task, evidence: [{ record: C, covers: x }] }), verdict ? no("criterion_mismatch") : expected],
  );
}
for (const [name, record, run, expected] of recordCalls) {
  for (const key of ["covers_paths", "requirement_ids", "profile_rev_ids"] as const) {
    arrays.push([name + "." + key, record[key], x => run({ ...record, [key]: x }), expected]);
  }
}
function verify(run: Probe[2], input: unknown, expected: unknown) {
  const result = run(input as never);
  if (typeof expected === "object") expect(result).toMatchObject(expected as object);
  else expect(result).toBe(expected);
}
function keyOf(name: string) {
  if (name === "missingEvidence" || name === "projection") return "criteria";
  return undefined;
}
it.each(objects)("N01 %s", (name, value, run, expected) => {
  const key = keyOf(name) ?? Object.keys(value)[0]!;
  const rest: Record<string, unknown> = { ...value };
  delete rest[key];
  for (const bad of [null, undefined, Object.assign(() => 1, value), 7, rest, Object.assign(Object.create(value), rest)]) verify(run, bad, expected);
});
function getter(value: object, key: string, run: Probe[2], expected: unknown) {
  for (const flip of [true, false]) {
    let calls = 0;
    const bad = Object.defineProperty(value instanceof Array ? [...value] : { ...value }, key, {
      get() { calls++; return flip ? calls : boom(); },
    });
    verify(run, bad, expected);
    expect(calls).toBe(0);
  }
}
it.each(objects)("N02 %s", (name, value, run, expected, access = expected) => getter(value, keyOf(name) ?? Object.keys(value)[0]!, run, access));
it("N02 вложенные поля", () => {
  getter(A.environment, "bb_version", x => q.validateEvidence({ ...A, environment: x }), fail("invalid_evidence"));
  const r = reaffirmedEvidenceInput();
  getter(r.reaffirmation as object, "at_commit", x => q.validateEvidence({ ...r, reaffirmation: x }), fail("invalid_evidence"));
});
it.each(objects)("N03 %s", (name, value, run, expected, access = expected) => {
  const revoked = Proxy.revocable(value, {});
  revoked.revoke();
  for (const bad of [revoked.proxy, new Proxy(value, { getOwnPropertyDescriptor: boom }), new Proxy(value, { getPrototypeOf: boom })]) verify(run, bad, access);
  if ("source_commit" in value) verify(run, new Proxy(value, { ownKeys: boom }), expected);
});
it.each(arrays)("N04 %s", (_, value, run, expected, access = expected, imitation = expected) => {
  const fake = { ...value, length: 1, some: () => true, includes: () => true, [Symbol.iterator]: () => [][Symbol.iterator]() };
  verify(run, fake, imitation);
  for (const bad of [[null], [undefined]]) verify(run, bad, expected);
  for (const bad of [new Array(1), Object.setPrototypeOf(new Array(1), value)]) verify(run, bad, access);
});
it.each(arrays)("N05 %s", (_, value, run, expected, access = expected) => getter(value, "0", run, access));
it.each([0, 1, 2])("N05 пакет #%i", i => {
  const pair = { record: A, facts: changed };
  getter([pair, pair, pair], String(i), x => q.markNeedsReview(x), { ...unavailable, error: { code: "snapshot_unavailable", fields: [["#0"], ["#1"], ["#2"]][i] } });
});

it("N06 подмены методов и итератора", () => {
  let calls = 0;
  const yes = () => { calls++; return true; };
  const fake = Object.assign([], { some: yes });
  expect(q.decideProof(C, fake, subject)).toEqual(no("criterion_mismatch"));
  expect(q.blockerSatisfied("blocks", "ship", "C", fake)).toBe("unresolved");
  const task_ids = Object.assign(["other"], { includes: yes, *[Symbol.iterator]() { calls++; yield "ship"; } });
  expect(q.checkApplicabilityForRelease([C], { ...target, task_ids })).toMatchObject(fail("release_evidence_not_current"));
  expect(calls).toBe(0);
});
it("N07 чужой индекс", () => {
  const records = new Proxy([{ ...C, task_id: "other" }], { get: (t, k) => k === "0" ? C : Reflect.get(t, k) });
  expect(release(records)).toMatchObject(fail("release_evidence_not_current"));
});
it("N08 путь скрыт при повторе", () => {
  let seen = false;
  const facts = new Proxy(changed, { get(t, k) {
    if (k !== "changed_paths") return Reflect.get(t, k);
    if (seen) return [];
    seen = true;
    return ["src/core/quality/x.ts"];
  } });
  const record = q.reassess(A, facts) as q.EvidenceRecord;
  expect(record.applicability).toBe("needs_review");
  expect(q.evidenceComplete({ ...task, evidence: [{ record, covers: [link] }] })).toBe(false);
  expect(q.blockerSatisfied("blocks", "ship", "C", [record])).toBe("unresolved");
  expect(release([record])).toMatchObject(fail("release_evidence_not_current"));
});
function changing<T extends object>(obj: T, key: string, later: unknown) {
  let reads = 0;
  const proxy = new Proxy(obj, {
    get: (t, k) => k === key ? later : Reflect.get(t, k),
    getOwnPropertyDescriptor(t, k) {
      const field = Object.getOwnPropertyDescriptor(t, k);
      return k === key && reads++ ? { ...field, value: later } : field;
    },
  });
  return { proxy, count: () => reads };
}
it("N09 id берётся один раз", () => {
  const id = changing(C, "id", "foreign");
  expect(release([id.proxy])).toEqual({ ok: true, value: ["ev-1"] });
  expect(id.count()).toBe(1);
});
it("N10 имитация и предмет", () => {
  const sim = { ...C, simulated: true };
  expect(q.decideProof(sim, [link], changing(subject, "live_pass", false).proxy)).toEqual(no("not_live_pass"));
  const { states, live_pass, ...partial } = subject;
  for (const bad of [null, Object.assign(() => 1, subject), { ...partial, states }, { ...partial, live_pass }, partial]) {
    expect(q.decideProof(sim, [link], bad as never)).toEqual(no("subject_invalid"));
  }
});
it("N11 покрытие и решение", () => {
  for (const bad of [Object.assign(() => 1, link), null, { ...link, criterion_text: "recovers" }, { ...link, criterion_version: 2 }]) {
    expect(q.decideProof(C, [bad], subject)).toEqual(no("criterion_mismatch"));
  }
  const forged = { ...A, reaffirmation: { ...(reaffirmedEvidenceInput().reaffirmation as object), evidence_id: "other" } } as q.EvidenceRecord;
  expect(q.validateNewEvidence(forged)).toMatchObject(fail("invalid_evidence"));
  expect(q.reassess(forged, f)).toMatchObject(unavailable);
});
it("N12 история", () => {
  for (const retired of [undefined, new Array(1), [removed, removed], [{ ...removed, version: 2 }, removed],
    [{ ...removed, task_id: "other" }], ...[0, 9007199254740992, 9007199254740991].map(version => [{ ...removed, version }])]) {
    expect(q.applyCriterionChange([], add, { ...ctx, retired: retired as never })).toMatchObject(unavailable);
  }
  expect(q.applyCriterionChange([c], { op: "edit", id: "check" }, { ...ctx, retired: [removed] })).toMatchObject(unavailable);
});
it("N13 версия 2 в истории", () => {
  const v2 = { ...removed, version: 2 };
  for (const retired of [[changing(v2, "version", 1).proxy], Object.assign([v2], { reduce: () => 0 })]) {
    expect(q.applyCriterionChange([], add, { ...ctx, retired })).toMatchObject({ ok: true, value: { criteria: [{ version: 3 }] } });
  }
  getter(v2, "version", x => q.applyCriterionChange([], add, { ...ctx, retired: [x] }), unavailable);
});
it("N16 членство редакции", () => {
  for (const criteria of [[{ ...c, version: 2 }], [], [c, c], [{ ...c, text: "recovers" }]]) {
    expect(q.criterionVerdict({ ...task, criteria }, c)).toEqual(no("criterion_mismatch"));
    expect(q.evidenceComplete({ ...task, criteria })).toBe(false);
  }
  for (const criteria of [[null], new Array(1)]) {
    expect(q.criterionVerdict({ ...task, criteria }, c)).toEqual(no("subject_invalid"));
    expect(q.evidenceComplete({ ...task, criteria })).toBe(false);
  }
});
it("N17 diff и база", () => {
  const facts = { ...f, changed_paths: ["./src/core/quality/x.ts"] };
  expect(q.reassess(A, facts)).toMatchObject({ applicability: "needs_review", applicability_reason: "diff_invalid" });
  expect(q.reaffirm(stale, { ...req, facts })).toMatchObject(fail("diff_invalid"));
  expect(q.reassess(A, { ...f, base_sha: "B" })).toMatchObject(unavailable);
});
it("N18 пустые наборы и имитация", () => {
  expect(release([])).toMatchObject(fail("release_evidence_empty"));
  expect(q.evidenceCompleteProjection({ ...task, criteria: [] })).toEqual(absent);
  for (const property of ["process_recovery", "no_rerun"] as const) expect(q.checkProofSufficiency(property, ["screenshot"])).toMatchObject(fail("insufficient_check_type"));
  for (const kind of ["К", "С", "Р"] as const) expect(q.checkSimulation({ ...A, simulated: true }, kind, "acceptance")).toMatchObject(fail("simulated_evidence_denied"));
});
it("G01 независимая копия", () => {
  const { assessed_candidate, ...original } = A;
  const input = { ...original, environment: { ...A.environment } };
  const results = [q.validateEvidence(input), q.validateNewEvidence(input)];
  input.environment.bb_version = "other";
  for (const result of results) expect(result).toMatchObject({ ok: true, value: { environment: { bb_version: "1.2.3" } } });
});
it("G02 пустой diff", () => {
  expect(q.reassess(A, f)).toMatchObject({ applicability: "current", assessed_candidate: "C" });
  expect(q.markNeedsReview([{ record: A, facts: f }])).toEqual({ ok: true, value: [] });
});
it("G03 покрытый путь", () => {
  expect(q.markNeedsReview([{ record: A, facts: changed }])).toMatchObject({ ok: true, value: [{ applicability: "needs_review" }] });
  const r = q.reaffirm(stale, req);
  expect(r).toMatchObject({ ok: true, value: { applicability: "reaffirmed", assessed_candidate: "C" } });
  if (r.ok) expect(q.supersede(r.value, "ev-2")).toMatchObject({ superseded_by: "ev-2" });
});
it("G04 живая запись", () => {
  expect(q.decideProof(C, [link], subject)).toEqual({ applicable: true });
  expect(q.criterionVerdict(task, c)).toEqual({ applicable: true });
  expect(q.missingEvidence(task)).toEqual([]);
  expect(q.evidenceComplete(task)).toBe(true);
  expect(q.evidenceCompleteProjection(task)).toEqual({ evidence_complete: true, missing: [] });
});
it("G05 подтверждённая запись", () => {
  const r = q.reaffirm(stale, req);
  if (!r.ok) throw new Error(r.error.message);
  expect(q.blockerSatisfied("blocks", "ship", "C", [r.value])).toBe("resolved");
  expect(q.blockerSatisfied("discovered_from", "ship", "C", [r.value])).toBe("not_applicable");
  expect(release([r.value])).toEqual({ ok: true, value: ["ev-1"] });
});
it("G06 достаточность", () => {
  expect(q.checkProofSufficiency("ui_visible", ["screenshot"]).ok).toBe(true);
  expect(q.checkProofSufficiency("process_recovery", ["log"]).ok).toBe(true);
  const sim = { ...C, simulated: true };
  expect(q.checkSimulation(sim, "К", "record").ok).toBe(true);
  expect(q.checkSimulation(sim, "М", "acceptance").ok).toBe(true);
  expect(q.decideProof(sim, [link], subject)).toEqual(no("not_live_pass"));
});
it("G07 последовательность номеров", () => {
  expect(q.applyCriterionChange([], add, ctx)).toMatchObject({ ok: true, value: { criteria: [{ version: 1 }] } });
  for (const text of ["boots once", "recovers"]) {
    expect(q.applyCriterionChange([], { op: "add", criterion: { ...c, text } }, { ...ctx, retired: [removed] })).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
  }
  expect(q.applyCriterionChange([], add, { ...ctx, retired: [removed, { ...removed, version: 2 }] })).toMatchObject({ ok: true, value: { criteria: [{ version: 3 }] } });
  expect(q.applyCriterionChange([], add, { ...ctx, retired: [removed, { ...removed, version: 3 }] })).toMatchObject({ ok: true, value: { criteria: [{ version: 4 }] } });
});
it("G09 дескрипторы без get/has и методов", () => {
  let calls = 0;
  const trap = (): never => { calls++; return boom(); };
  class Records extends Array<q.EvidenceRecord> {}
  Object.assign(Records.prototype, { map: trap, some: trap, filter: trap, [Symbol.iterator]: trap });
  expect(release(new Records(new Proxy(C, { get: trap, has: trap })))).toEqual({ ok: true, value: ["ev-1"] });
  const counts: Record<string, number> = {};
  const shared = new Proxy(c, { getOwnPropertyDescriptor(t, k) {
    counts[String(k)] = (counts[String(k)] ?? 0) + 1;
    return Object.getOwnPropertyDescriptor(t, k);
  }, get: trap, has: trap });
  expect(q.criterionVerdict({ ...task, criteria: [shared] }, shared)).toEqual({ applicable: true });
  expect(counts).toEqual({ id: 1, task_id: 1, version: 1, text: 1, mandatory: 1, changed_by: 1, obligation_kind: 1 });
  expect(calls).toBe(0);
});

it("N03 повтор ссылки с бросающим дескриптором и собственным id", () => {
  let calls = 0;
  const bad = new Proxy(C, { getOwnPropertyDescriptor(t, k) {
    if (k === "task_id") { calls++; return boom(); }
    return Object.getOwnPropertyDescriptor(t, k);
  } });
  expect(release([bad, bad])).toMatchObject({ ok: false, error: { code: "release_evidence_not_current", fields: ["ev-1", "ev-1"] } });
  expect(calls).toBe(1);
});
it("G09 одна строгая запись и одна ссылка на массив", () => {
  const count = { keys: 0, optional: 0, length: 0, index: 0 };
  const names = new Proxy(["ship"], { getOwnPropertyDescriptor(t, k) {
    if (k === "length") count.length++;
    if (k === "0") count.index++;
    return Object.getOwnPropertyDescriptor(t, k);
  } });
  const e = new Proxy({ ...C, requirement_ids: names }, {
    ownKeys(t) { count.keys++; return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor(t, k) {
      if (k === "reaffirmation") count.optional++;
      return Object.getOwnPropertyDescriptor(t, k);
    },
  });
  expect(q.checkApplicabilityForRelease([e, e], { ...target, task_ids: names })).toEqual({ ok: true, value: ["ev-1", "ev-1"] });
  expect(count).toEqual({ keys: 1, optional: 1, length: 1, index: 1 });
});

it("N02 аксессор вместо записи и покрытия в T", () => {
  for (const [key, reason] of [["record", "record_invalid"], ["covers", "criterion_mismatch"]]) {
    const row = Object.defineProperty({ record: C, covers: [link] }, key, { get: boom });
    const view = { ...task, evidence: [row] };
    expect(q.criterionVerdict(view, c)).toEqual(no(reason));
    expect(q.evidenceCompleteProjection(view)).toEqual(missing);
  }
});
it("N03 строгая запись не теряет исчезнувший ключ или лишнее поле", () => {
  const hidden = new Proxy(C, { getOwnPropertyDescriptor: (t, k) => k === "artifact_hash" ? undefined : Object.getOwnPropertyDescriptor(t, k) });
  expect(q.validateEvidence(hidden)).toMatchObject(fail("invalid_evidence"));
  expect(q.validateEvidence({ ...C, extra: true })).toMatchObject(fail("invalid_evidence"));
  const cycle: Record<string, unknown> = { ...C };
  cycle.environment = cycle;
  expect(q.validateEvidence(cycle)).toMatchObject(fail("invalid_evidence"));
});
it("N16 сравнение всех полей, обязательность по умолчанию и недоступность задачи", () => {
  for (const patch of [{ mandatory: false }, { changed_by: "qa" }, { task_id: "other" }, { obligation_kind: "К" as const }]) {
    expect(q.criterionVerdict(task, { ...c, ...patch })).toEqual(no("criterion_mismatch"));
  }
  const { mandatory, ...rest } = c;
  expect(q.criterionVerdict(task, rest as q.Criterion)).toEqual({ applicable: true });
  for (const patch of [{ task_id: "" }, { candidate_sha: "" }]) {
    expect(q.evidenceCompleteProjection({ ...task, ...patch })).toEqual(missing);
  }
});
it("N01 отсутствие структуры запроса и неполные факты различаются", () => {
  expect(q.reaffirm(stale, { ...req, facts: undefined as never })).toMatchObject(unavailable);
  expect(q.reaffirm(stale, { ...req, facts: { ...f, test_version: "" } })).toMatchObject(fail("invalid_reaffirmation"));
});

it("P7-05c R3-01 порт сохраняет причину отказа на копии", () => {
  const bad = { ...A, log_ref: null };
  const error = { ok: false, error: { code: "invalid_evidence", message: "Доказательство неполно или неверно: log_ref.", fields: ["log_ref"] } };
  expect(q.validateEvidence(bad)).toStrictEqual(error);
  expect(q.validateNewEvidence(bad)).toStrictEqual(error);
  expect(q.checkSimulation(bad, "К", "record")).toStrictEqual(error);
  expect(q.supersede(bad, "ev-2")).toStrictEqual(error);
  expect(q.supersede(A, A.id)).toStrictEqual({ ok: false, error: { code: "invalid_evidence", message: "Требуется ссылка на другое доказательство." } });
});
it("P7-05c R3-02 неизвестный вид, этап или свойство", () => {
  expect(q.checkSimulation(A, "bogus" as never, "record")).toMatchObject(fail("simulated_evidence_denied"));
  expect(q.checkSimulation(A, "К", "bogus" as never)).toMatchObject(fail("simulated_evidence_denied"));
  expect(q.checkProofSufficiency("bogus" as never, ["log"])).toMatchObject(fail("insufficient_check_type"));
});
it("P7-05c R3-03 закрытый порт", async () => {
  expect(Object.keys(await import("./index.ts")).sort()).toStrictEqual([
    "applyCriterionChange", "assessApplicability", "blockerSatisfied", "checkApplicabilityForRelease",
    "checkProofSufficiency", "checkSimulation", "criterionVerdict", "decideProof", "evidenceComplete",
    "evidenceCompleteProjection", "markNeedsReview", "missingEvidence", "reaffirm", "reassess",
    "supersede", "validateEvidence", "validateNewEvidence", "writeCriterionChange",
  ]);
});
it("P7-05c R3-04 проверка всего снимка до снятия блокировки", () => {
  const bad = { ...C, log_ref: null };
  const failed = { ...C, result: "fail", id: "ev-2" } as const;
  let calls = 0;
  const accessor = Object.defineProperty([C], "1", { get() { calls++; return C; } });
  for (const list of [[C, bad], [bad, C], [C, null], [C, ,], accessor, []]) {
    expect(q.blockerSatisfied("blocks", "ship", "C", list as q.EvidenceRecord[])).toBe("unresolved");
  }
  expect(calls).toBe(0);
  for (const list of [[C], [failed, C], [C, failed]]) {
    expect(q.blockerSatisfied("blocks", "ship", "C", list)).toBe("resolved");
  }
  expect(q.blockerSatisfied("discovered_from", "ship", "C", [C, bad])).toBe("not_applicable");
});
it("P7-05c R3-05 исключение дескриптора индекса", () => {
  const bad = new Proxy([C], { getOwnPropertyDescriptor(t, k) {
    return k === "0" ? boom() : Object.getOwnPropertyDescriptor(t, k);
  } });
  expect(release(bad)).toMatchObject(unavailable);
  expect(q.reaffirm(stale, { ...req, facts: { ...f, changed_paths: bad as never } })).toMatchObject(unavailable);
});

it.each(["", " ", "\t"])("T824-01 supersede сохраняет диагностику при id=%j", id => {
  expect.soft(q.supersede({ ...A, log_ref: null }, id)).toStrictEqual({
    ok: false, error: { code: "invalid_evidence", message: "Доказательство неполно или неверно: log_ref.", fields: ["log_ref"] },
  });
  expect(q.supersede(A, id)).toStrictEqual({
    ok: false, error: { code: "invalid_evidence", message: "Требуется ссылка на другое доказательство." },
  });
});

it("P3B-13 (К5): признак доказательства владельца — только булев", () => {
  const own = { actor: req.taskAuthor, taskAuthor: req.taskAuthor, retired: [] };
  expect(q.applyCriterionChange([], add, { ...own, ownerProofVerified: true }).ok).toBe(true);
  expect(q.applyCriterionChange([], add, { ...own, ownerProofVerified: false })).toMatchObject(fail("separation_violation"));
  expect(q.applyCriterionChange([], add, { ...own, ownerProofVerified: "true" } as never)).toMatchObject(unavailable);
});
