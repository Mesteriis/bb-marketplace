// P7-05, заход 3: функция-решение decideProof (факты → вердикт с причиной) и её отказные пути.
import { describe, expect, it } from "vitest";
import { reaffirmedEvidenceInput, validEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import { decideProof, type ProofSubject } from "./proof.ts";

const subject = (over: Partial<ProofSubject> = {}): ProofSubject => ({
  task_id: "task-1", candidate_sha: "abc1234", states: "current", live_pass: true, ...over,
});
const crit = { id: "c1", version: 1, text: "Работает", task_id: "task-1" };
const cover = [{ criterion_id: "c1", criterion_version: 1, criterion_text: "Работает" }];
const rec = (over: Record<string, unknown> = {}) => validEvidenceInput(over);

describe("decideProof: причина отказа", () => {
  it("всё совпало → применимо", () => {
    expect(decideProof(rec(), undefined, subject())).toEqual({ applicable: true });
    expect(decideProof(rec(), cover, subject({ criterion: crit }))).toEqual({ applicable: true });
  });

  it("предмет проверки неполон → subject_invalid", () => {
    for (const bad of [{ task_id: "" }, { task_id: " " }, { candidate_sha: "" }, { criterion: { ...crit, id: "" } }, { criterion: { ...crit, version: 0 } },
      { criterion: { ...crit, version: 1.5 } }, { criterion: { ...crit, text: " " } }, { criterion: { ...crit, task_id: "" } }]) {
      expect(decideProof(rec(), cover, subject(bad))).toEqual({ applicable: false, reason: "subject_invalid" });
    }
    expect(decideProof(rec(), undefined, subject({ task_id: undefined as unknown as string }))).toEqual({ applicable: false, reason: "subject_invalid" });
  });

  it("запись не проходит валидацию (в том числе без simulated или reaffirmed без решения) → record_invalid", () => {
    const noSim = rec();
    delete noSim.simulated;
    const noDecision = reaffirmedEvidenceInput();
    delete noDecision.reaffirmation;
    for (const bad of [noSim, noDecision, null, "x", rec({ log_ref: null }), reaffirmedEvidenceInput({ reaffirmation: { ...(reaffirmedEvidenceInput().reaffirmation as object), test_version: "" } })]) {
      expect(decideProof(bad, undefined, subject({ states: "current_or_reaffirmed" }))).toEqual({ applicable: false, reason: "record_invalid" });
    }
  });

  it("другая задача записи или критерия → task_mismatch", () => {
    expect(decideProof(rec({ task_id: "task-2" }), undefined, subject())).toEqual({ applicable: false, reason: "task_mismatch" });
    expect(decideProof(rec(), cover, subject({ criterion: { ...crit, task_id: "task-2" } }))).toEqual({ applicable: false, reason: "task_mismatch" });
  });

  it("состояние не допускается потребителем → state_not_proven", () => {
    expect(decideProof(rec({ applicability: "needs_review" }), undefined, subject())).toEqual({ applicable: false, reason: "state_not_proven" });
    expect(decideProof(reaffirmedEvidenceInput(), undefined, subject())).toEqual({ applicable: false, reason: "state_not_proven" });
    expect(decideProof(reaffirmedEvidenceInput({ assessed_candidate: "abc1234" }), undefined, subject({ states: "current_or_reaffirmed" }))).toEqual({ applicable: true });
  });

  it("кандидат не совпал → candidate_mismatch", () => {
    expect(decideProof(rec(), undefined, subject({ candidate_sha: "zzz" }))).toEqual({ applicable: false, reason: "candidate_mismatch" });
    expect(decideProof(rec({ assessed_candidate: "zzz" }), undefined, subject())).toEqual({ applicable: false, reason: "candidate_mismatch" });
  });

  it("не живой pass → not_live_pass; без требования live_pass уровень и результат не судятся", () => {
    for (const over of [{ level: "claimed" }, { level: "found_in_code" }, { result: "fail" }, { result: "not_run", log_ref: null }, { simulated: true }]) {
      expect(decideProof(rec(over), undefined, subject())).toEqual({ applicable: false, reason: "not_live_pass" });
      expect(decideProof(rec(over), undefined, subject({ live_pass: false })).applicable).toBe(true);
    }
  });

  it("покрытие критерия не совпало по id, версии, тексту или отсутствует → criterion_mismatch", () => {
    for (const c of [[{ ...cover[0], criterion_id: "c2" }], [{ ...cover[0], criterion_version: 2 }], [{ ...cover[0], criterion_text: "Другое" }], [], undefined,
      [{ criterion_id: undefined, criterion_version: undefined, criterion_text: undefined }]]) {
      expect(decideProof(rec(), c as never, subject({ criterion: crit }))).toEqual({ applicable: false, reason: "criterion_mismatch" });
    }
  });
});
