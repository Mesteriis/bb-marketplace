import { checkProofSufficiency, checkSimulation, criterionVerdict, evidenceCompleteProjection, missingEvidence, validateNewEvidence } from "./index.ts";
import { reviewTriggers } from "./applicability.ts";
import { expect, it } from "vitest";
import { validEvidenceInput, reaffirmedEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import {
  applyCriterionChange, assessApplicability, blockerSatisfied, checkApplicabilityForRelease, decideProof, evidenceComplete,
  markNeedsReview, reaffirm, reassess, supersede, validateEvidence, type EvidenceRecord, type ProofSubject,
} from "./index.ts";

const criterion = { id: "check", task_id: "task-1", text: "boots once", mandatory: true, version: 1 };
const ctx = { actor: { id: "qa" }, taskAuthor: { id: "author" } };
it.each([undefined, null, new Array(1), [null], [{ id: "check", version: 0 }],
  [{ id: "check", version: 9007199254740992 }], [{ id: "check", version: 9007199254740991 }],
].map((retired) => ({ retired })))("T637-01: история %j не позволяет выдать версию", ({ retired }) => {
  expect(applyCriterionChange([], { op: "add", criterion }, { ...ctx, retired: retired as never }))
    .toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
});

const rec = validEvidenceInput() as EvidenceRecord;
const decision = reaffirmedEvidenceInput().reaffirmation as NonNullable<EvidenceRecord["reaffirmation"]>;
const facts = { base_sha: "abc1234", candidate_sha: "C", changed_paths: ["src/core/quality/x.ts"],
  test_version: "test-v5", contract_rev_id: "contract-rev-7", env_fingerprint: "bb-1.2.3" };
const request = { reviewer: ctx.actor, taskAuthor: ctx.taskAuthor, reason: "изменился комментарий", at: 4000, facts };
const target = { candidate_sha: "C", task_ids: ["task-1"] };
it.each([
  ["вложение B", { reaffirmation: decision }, { base_sha: "def5678" }],
  ["чужая база", {}, { base_sha: "def5678" }],
  ["пустая база", { reaffirmation: { ...decision, at_commit: "" } }, { base_sha: "" }],
  ["нет версии", { test_version: "" }, { test_version: "" }],
  ["нет решения", { applicability: "reaffirmed" }, {}],
] as const)("T637-02: %s не допускает переход", (_, patch, diff) => {
  const record = Object.freeze({ ...rec, ...patch });
  const input = { ...facts, changed_paths: [], ...diff };
  const failed = { ok: false, error: { code: "snapshot_unavailable" } };
  expect.soft(assessApplicability(record, input)).toMatchObject(failed);
  const next = reassess(record, input) as EvidenceRecord;
  expect.soft(next).toMatchObject(failed);
  expect.soft(validateEvidence(next).ok).toBe(false);
  expect.soft(markNeedsReview([{ record, facts: input }])).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  expect.soft(reaffirm(next, { ...request, facts: { ...facts, base_sha: "def5678" } }).ok).toBe(false);
  expect.soft(blockerSatisfied("blocks", "task-1", "C", [next])).toBe("unresolved");
  expect(checkApplicabilityForRelease([next], target).ok).toBe(false);
});

it("T637-02: пустое решение нельзя заменить исправным", () => {
  const stale = { ...rec, applicability: "needs_review", reaffirmation: { ...decision, at_commit: "" } } as const;
  expect(reaffirm(stale, { ...request, facts: { ...facts, base_sha: "" } }).ok).toBe(false);
});

it("T637-02: ручное подтверждение требует канонический diff", () => {
  const bad = { ...facts, changed_paths: ["./src/core/quality/x.ts"] };
  const stale = reassess(rec, bad);
  if ("ok" in stale) throw new Error(stale.error.message);
  expect(stale.applicability_reason).toContain("diff_invalid");
  expect(reaffirm(stale, { ...request, facts: bad })).toMatchObject({ ok: false, error: { code: "diff_invalid" } });
  expect(reaffirm(stale, request)).toMatchObject({ ok: true, value: { applicability: "reaffirmed" } });
});

it.each([{ records: new Array(1) }, { records: [null] }, { records: [] }])("T637-03: отказ отбора %#", ({ records }) => {
  expect(checkApplicabilityForRelease(records, target).ok).toBe(false);
});

const item = { criterion_id: "check", criterion_version: 1, criterion_text: "boots once" };
const base = { task_id: "task-1", candidate_sha: "abc1234", criterion };
const subject = { ...base, states: "current", live_pass: true };
it.each([base, { ...base, states: "current" }, { ...base, live_pass: false }, { ...base, states: "other", live_pass: false }])
("неполный предмет %# не допускает симуляцию", (s) => {
  expect(decideProof({ ...rec, simulated: true }, [item], s as ProofSubject)).toEqual({ applicable: false, reason: "subject_invalid" });
});

it.each([
  ["array", { some: () => true }, subject, "criterion_mismatch"],
  ["object", [Object.assign(() => true, item)], subject, "criterion_mismatch"],
  ["nullItem", [null], subject, "criterion_mismatch"],
  ["subjectObject", [item], Object.assign(() => true, subject), "subject_invalid"],
  ["subjectNull", [item], null, "subject_invalid"],
] as const)("форма %s даёт штатный отказ", (_, cover, s, reason) => {
  let result;
  try { result = decideProof(rec, cover, s as ProofSubject); }
  catch { result = "исключение вместо отказа"; }
  expect(result).toEqual({ applicable: false, reason });
});

it("отказ публичного порта не содержит запись для сохранения", () => {
  const foreign = { ...facts, base_sha: "B" };
  expect(assessApplicability(rec, foreign)).not.toHaveProperty("applicability");
  expect(reassess(rec, foreign)).not.toHaveProperty("applicability");
});
it("неполный diff не становится пустым", () => {
  expect(reassess(rec, { ...facts, changed_paths: undefined as never })).toMatchObject({
    ok: false, error: { code: "snapshot_unavailable" },
  });
});
it("чужая история не выдаёт версию", () => {
  const retired = [{ id: "check", version: 1, task_id: "other" }];
  expect(applyCriterionChange([], { op: "add", criterion }, { ...ctx, retired }).ok).toBe(false);
});

it("разреженный список критериев не подтверждает полноту", () => {
  const criteria = [{ ...criterion, changed_by: null }, ,] as never;
  expect(evidenceComplete({ ...base, criteria, evidence: [{ record: rec, covers: [item] }] })).toBe(false);
});

it("подставной some не снимает blocks", () => {
  expect(blockerSatisfied("blocks", "task-1", "abc1234", { some: () => true } as never)).toBe("unresolved");
});

it("недопустимая операция не превращается в удаление", () => {
  const decision = { id: "vote", action: "remove", criterion_id: "check", criterion_version: 1 } as const;
  expect(applyCriterionChange([{ ...criterion, changed_by: null }], { op: "unknown", id: "check" } as never,
    { ...ctx, retired: [], decision }).ok).toBe(false);
});

it("замена требует корректного входа и ссылки на другое доказательство", () => {
  expect(supersede({ ...rec, reaffirmation: decision }, "new")).toMatchObject({ ok: false });
  expect(supersede(rec, "ev-1")).toMatchObject({ ok: false });
  expect(supersede(rec, " ")).toMatchObject({ ok: false });
});


const current = { ...criterion, changed_by: null };
const link = { record: rec, covers: [item] };
const task = { ...base, criteria: [current], evidence: [link] };
const selected = { ...target, candidate_sha: "abc1234" };
const retired = [{ id: "check", version: 1 }];
const add = { op: "add", criterion } as const;

it("T708-01: собственный some пустого покрытия", () => {
  const covers = Object.assign([], { some: () => true });
  expect(evidenceComplete({ ...task, evidence: [{ record: rec, covers }] })).toBe(false);
});
it("T708-01: собственный some пустого блокера", () => {
  expect(blockerSatisfied("blocks", "task-1", "abc1234", Object.assign([], { some: () => true }))).toBe("unresolved");
});
it("T708-01: подставной filter не скрывает обязательный критерий", () => {
  const criteria = Object.assign([current], { filter: () => [] });
  expect(evidenceComplete({ ...task, criteria, evidence: [] })).toBe(false);
});
it("T708-01: затронутый путь не скрывается методом some", () => {
  const changed_paths = Object.assign(["src/core/quality/x.ts"], { some: () => false });
  expect(reassess(rec, { ...facts, changed_paths })).toMatchObject({ applicability: "needs_review" });
});
it("T707-02: итератор не подменяет задачу", () => {
  const list = Object.assign([{ ...rec, task_id: "other", id: "foreign" }], { *[Symbol.iterator]() { yield rec; } });
  expect(checkApplicabilityForRelease(list, selected).ok).toBe(false);
});
it("T707-02: чужой includes", () => {
  const task_ids = Object.assign([], { includes: () => true });
  expect(checkApplicabilityForRelease([rec], { ...selected, task_ids }).ok).toBe(false);
});
it("T707-02: отбор выдаёт только проверенные ID", () => {
  const list = Object.assign([rec], { map: () => ["foreign"] });
  expect(checkApplicabilityForRelease(list, selected)).toEqual({ ok: true, value: ["ev-1"] });
});
it("T708-01: пустой итератор не скрывает дырку", () => {
  const list = Object.assign(new Array(1), { [Symbol.iterator]: () => [][Symbol.iterator]() });
  expect(checkApplicabilityForRelease(list, selected).ok).toBe(false);
});
it("T708-02: reduce не сбрасывает номер версии", () => {
  const history = Object.assign([...retired], { reduce: () => 0 });
  expect(applyCriterionChange([], add, { ...ctx, retired: history })).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
});
it("T707-01: повтор удаления", () => {
  expect(applyCriterionChange([], add, { ...ctx, retired: [...retired, ...retired] }))
    .toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
});
it("oldActive: действующая версия уже удалена", () => {
  expect(applyCriterionChange([current], { op: "edit", id: "check", text: "recovers" }, { ...ctx, retired }))
    .toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
});
it("№30: current сравнивается только с запуском", () => {
  const forged = { ...rec, reaffirmation: { ...decision, test_version: "v6" } };
  expect(reviewTriggers(forged, { ...facts, changed_paths: [] })).toEqual([]);
});
it("T708-03: смешанный пакет отклонён целиком с номером элемента", () => {
  const bad = { record: { ...rec, id: "ev-2" }, facts: { ...facts, changed_paths: undefined as never } };
  const out = markNeedsReview([{ record: rec, facts }, bad]);
  expect(out).toMatchObject({ ok: false, error: { code: "snapshot_unavailable", fields: ["#1"] } });
  expect(out).not.toHaveProperty("value");
});

const impostor = <T extends object>(value: T): T => Object.assign(() => undefined, value);
const fakeList = { length: 1, 0: rec, some: () => true } as never;
const stale = { ...rec, applicability: "needs_review" } as const;
const invalid = { ...ctx, retired: [] };
const probes: [string, () => unknown, unknown][] = [
  ["validateEvidence.record", () => validateEvidence(impostor(rec)), { ok: false }],
  ["validateNewEvidence.record", () => validateNewEvidence(impostor(rec)), { ok: false }],
  ["checkSimulation.evidence", () => checkSimulation(impostor(rec), "М", "record"), { ok: false }],
  ["checkProofSufficiency.kinds", () => checkProofSufficiency("ui_visible", fakeList), { ok: false }],
  ["assessApplicability.record", () => assessApplicability(impostor(rec), facts), { ok: false }],
  ["assessApplicability.facts", () => assessApplicability(rec, impostor(facts)), { ok: false }],
  ["reassess.record", () => reassess(impostor(rec), facts), { ok: false }],
  ["reassess.facts", () => reassess(rec, impostor(facts)), { ok: false }],
  ["reassess.changed_paths", () => reassess(rec, { ...facts, changed_paths: fakeList }), { ok: false }],
  ["markNeedsReview.items", () => markNeedsReview(fakeList), { ok: false }],
  ["markNeedsReview.item", () => markNeedsReview([impostor({ record: rec, facts })]), { ok: false }],
  ["reaffirm.record", () => reaffirm(impostor(stale), request), { ok: false }],
  ["reaffirm.request", () => reaffirm(stale, impostor(request)), { ok: false }],
  ["reaffirm.facts", () => reaffirm(stale, { ...request, facts: impostor(facts) }), { ok: false }],
  ["supersede.record", () => supersede(impostor(rec), "next"), { ok: false }],
  ["release.records", () => checkApplicabilityForRelease(fakeList, selected), { ok: false }],
  ["release.target", () => checkApplicabilityForRelease([rec], impostor(selected)), { ok: false }],
  ["release.task_ids", () => checkApplicabilityForRelease([rec], { ...selected, task_ids: fakeList }), { ok: false }],
  ["applyCriterionChange.list", () => applyCriterionChange(fakeList, add, invalid), { ok: false }],
  ["applyCriterionChange.change", () => applyCriterionChange([], impostor(add), invalid), { ok: false }],
  ["applyCriterionChange.ctx", () => applyCriterionChange([], add, impostor(invalid)), { ok: false }],
  ["applyCriterionChange.retired", () => applyCriterionChange([], add, { ...ctx, retired: fakeList }), { ok: false }],
  ["criterionVerdict.task", () => criterionVerdict(impostor(task), current), { applicable: false }],
  ["criterionVerdict.criterion", () => criterionVerdict(task, impostor(current)), { applicable: false }],
  ["evidenceComplete.task", () => evidenceComplete(impostor(task)), false],
  ["evidenceComplete.criteria", () => evidenceComplete({ ...task, criteria: fakeList }), false],
  ["evidenceComplete.evidence", () => evidenceComplete({ ...task, evidence: fakeList }), false],
  ["evidenceCompleteProjection.task", () => evidenceCompleteProjection(impostor(task)), { evidence_complete: false }],
  ["missingEvidence.task", () => missingEvidence(impostor(task)), []],
  ["blockerSatisfied.evidence", () => blockerSatisfied("blocks", "task-1", "abc1234", fakeList), "unresolved"],
  ["decideProof.record", () => decideProof(impostor(rec), [item], subject as ProofSubject), { applicable: false }],
  ["decideProof.cover", () => decideProof(rec, fakeList, subject as ProofSubject), { applicable: false }],
  ["decideProof.subject", () => decideProof(rec, [item], impostor(subject) as ProofSubject), { applicable: false }],
];
it.each(probes)("самозванец %s", (_, run, expected) => {
  let actual;
  try { actual = run(); } catch { actual = "исключение"; }
  if (typeof expected === "object") expect(actual).toMatchObject(expected as object);
  else expect(actual).toBe(expected);
});

it("T708-03: дырка сообщает индекс", () => {
  expect(markNeedsReview(new Array(1))).toMatchObject({ ok: false, error: { code: "snapshot_unavailable", fields: ["#0"] } });
});
it("T708-03: успешный пакет выдаёт только изменённые записи", () => {
  expect(markNeedsReview([{ record: rec, facts }, { record: { ...rec, id: "ev-2" }, facts: { ...facts, changed_paths: [] } }]))
    .toMatchObject({ ok: true, value: [{ id: "ev-1", applicability: "needs_review" }] });
});
it("T707-02: отказ не читает геттер ID", () => {
  const hostile = Object.defineProperty({ ...rec }, "id", { get() { throw new Error("getter"); } });
  let result;
  try { result = checkApplicabilityForRelease([hostile], selected); } catch { result = "исключение"; }
  expect(result).toMatchObject({ ok: false });
});
it("T707-01: история удалений идёт по возрастанию", () => {
  expect(applyCriterionChange([], add, { ...ctx, retired: [{ id: "check", version: 3 }, ...retired] })).toMatchObject({ ok: false });
});

it("длина и собственные индексы не делают объект массивом", () => {
  const covers = { 0: item, length: 1 };
  expect(decideProof(rec, covers, subject as ProofSubject)).toEqual({ applicable: false, reason: "criterion_mismatch" });
});
it("reviewTriggers не вызывает some исходных путей записи", () => {
  const covers_paths = Object.assign(["src/core/quality/"], { some: () => false });
  expect(reviewTriggers({ ...rec, covers_paths }, facts)).toEqual(["covers_paths"]);
});
it("массив в роли элемента покрытия не читается как запись", () => {
  const covers = [Object.assign([], item)];
  expect(decideProof(rec, covers, subject as ProofSubject).applicable).toBe(false);
});
