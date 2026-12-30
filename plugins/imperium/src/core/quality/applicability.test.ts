// P7-05: применимость доказательств (ADR-0012 §5; R16): правила «факты → вердикт», reaffirmed только ревьюером.
import { describe, expect, it } from "vitest";
import { reaffirmedEvidenceInput, validEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import { assessApplicability, type ChangeFacts, checkApplicabilityForRelease, markNeedsReview, reaffirm, reassess, supersede } from "./applicability.ts";
import { type EvidenceRecord, validateEvidence } from "./evidence.ts";

const make = (over: Record<string, unknown> = {}): EvidenceRecord => {
  const r = validateEvidence(validEvidenceInput(over));
  if (!r.ok) throw new Error(`fixture invalid: ${JSON.stringify(r.error)}`);
  return r.value;
};
const makeReaffirmed = (over: Record<string, unknown> = {}): EvidenceRecord => {
  const r = validateEvidence(reaffirmedEvidenceInput(over));
  if (!r.ok) throw new Error(`fixture invalid: ${JSON.stringify(r.error)}`);
  return r.value;
};
const same: ChangeFacts = {
  base_sha: "abc1234", candidate_sha: "abc1234", changed_paths: [], contract_rev_id: "contract-rev-7", env_fingerprint: "bb-1.2.3", test_version: "test-v5",
};

describe("reassess: изменения после pass", () => {
  it("без изменений запись остаётся current и не копируется заново", () => {
    const ev = make();
    expect(reassess(ev, same)).toBe(ev);
  });

  it("изменение файла из covers_paths (точный файл) → needs_review с причиной", () => {
    const ev = make({ covers_paths: ["src/core/quality/evidence.ts"] });
    const r = reassess(ev, { ...same, candidate_sha: "c2", changed_paths: ["src/core/quality/evidence.ts"] });
    expect(r.applicability).toBe("needs_review");
    expect(r.applicability_reason).toBe("covers_paths");
  });

  it("изменение файла внутри покрытого каталога → needs_review", () => {
    const r = reassess(make({ covers_paths: ["src/core/quality/"] }), { ...same, changed_paths: ["src/core/quality/deep/x.ts"] });
    expect(r.applicability).toBe("needs_review");
  });

  it("каталог без косой черты покрывает вложенные файлы, но не соседа с общим префиксом", () => {
    const ev = make({ covers_paths: ["src/a"] });
    expect(reassess(ev, { ...same, changed_paths: ["src/a/x.ts"] }).applicability).toBe("needs_review");
    expect(reassess(ev, { ...same, changed_paths: ["src/ab/x.ts"] })).toBe(ev);
    expect(reassess(ev, { ...same, changed_paths: ["src/a"] }).applicability).toBe("needs_review");
  });

  it("изменение вне покрытия не трогает применимость, но фиксирует проверенного кандидата", () => {
    const ev = make();
    const r = reassess(ev, { ...same, candidate_sha: "c2", changed_paths: ["docs/readme.md"] });
    expect(r.applicability).toBe("current");
    expect(r.assessed_candidate).toBe("c2");
    expect(ev.assessed_candidate).toBeNull();
  });

  it.each([
    ["contract_rev_id", { contract_rev_id: "contract-rev-8" }],
    ["env_fingerprint", { env_fingerprint: "bb-1.3.0" }],
    ["test_version", { test_version: "test-v6" }],
  ])("смена %s → needs_review", (reason, patch) => {
    const r = reassess(make(), { ...same, ...patch });
    expect(r.applicability).toBe("needs_review");
    expect(r.applicability_reason).toBe(reason);
  });

  it("несколько причин перечислены в порядке covers_paths, contract_rev_id, env_fingerprint, test_version", () => {
    const r = reassess(make(), { ...same, changed_paths: ["src/core/quality/a.ts"], contract_rev_id: "x", env_fingerprint: "y", test_version: "z" });
    expect(r.applicability_reason).toBe("covers_paths,contract_rev_id,env_fingerprint,test_version");
  });

  it("needs_review и superseded не меняются", () => {
    const nr = make({ applicability: "needs_review", applicability_reason: "test_version" });
    expect(reassess(nr, { ...same, contract_rev_id: "q" })).toBe(nr);
    const sup = make({ applicability: "superseded", superseded_by: "ev-2" });
    expect(reassess(sup, { ...same, contract_rev_id: "q" })).toBe(sup);
  });

  it("исходная запись не изменяется (неизменяемая история)", () => {
    const ev = make();
    reassess(ev, { ...same, contract_rev_id: "q" });
    expect(ev.applicability).toBe("current");
  });
});

describe("идентификаторы базы и кандидата (T541-05, T542-02)", () => {
  it("diff от чужой базы не подтверждает применимость, даже если остальные факты равны", () => {
    const r = reassess(make(), { ...same, base_sha: "other999" });
    expect(r.applicability).toBe("needs_review");
    expect(r.applicability_reason).toBe("foreign_base");
  });

  it("неизвестный кандидат (пусто) не подтверждает применимость", () => {
    for (const candidate_sha of ["", "  "]) {
      const r = reassess(make(), { ...same, candidate_sha });
      expect(r.applicability_reason).toBe("candidate_unknown");
    }
  });

  it("пустая база — тоже чужая", () => {
    expect(reassess(make(), { ...same, base_sha: "" }).applicability_reason).toBe("foreign_base");
  });

  it("вердикт — чистая функция фактов: тот же вход, тот же ответ, исходные объекты не меняются", () => {
    const ev = make();
    const facts = { ...same, candidate_sha: "c9" };
    const v = assessApplicability(ev, facts);
    expect(v).toEqual({ applicability: "current", reasons: [], assessed_candidate: "c9" });
    expect(assessApplicability(ev, facts)).toEqual(v);
    expect(assessApplicability(make({ applicability: "needs_review" }), facts)).toEqual({ applicability: "needs_review", reasons: [], assessed_candidate: null });
  });

  it("у подтверждённой записи база — фиксация подтверждения, а не фиксация запуска", () => {
    const ev = makeReaffirmed();
    expect(reassess(ev, { ...same, base_sha: "def5678", candidate_sha: "def5678" })).toBe(ev);
    const r = reassess(ev, { ...same, base_sha: "abc1234", candidate_sha: "def5678" });
    expect(r.applicability_reason).toBe("foreign_base");
  });

  it("current с подложенным reaffirmation (мимо валидации) не меняет базу: сравнение идёт с запуском (T541-05)", () => {
    const forged: EvidenceRecord = { ...make(), reaffirmation: makeReaffirmed().reaffirmation as NonNullable<EvidenceRecord["reaffirmation"]> };
    const r = reassess(forged, { ...same, contract_rev_id: "contract-rev-8" });
    expect(r.applicability).toBe("needs_review");
    expect(r.applicability_reason).toBe("contract_rev_id");
    expect(reassess(forged, { ...same, base_sha: "def5678" }).applicability_reason).toBe("foreign_base");
  });

  it("у необязательно подтверждённой, снова ожидающей пересмотра записи эталоны не читаются из reaffirmation", () => {
    const stale = makeReaffirmed({ applicability: "needs_review", applicability_reason: "test_version" });
    expect(reassess(stale, { ...same, base_sha: "def5678", test_version: "test-v6" })).toBe(stale);
  });
});

describe("неканонические пути в diff и подложенные эталоны (T592-04, мутация QA №30)", () => {
  it.each(["./src/core/quality/x.ts", "src//core/quality/x.ts", "../x", "/abs/x", "src\\x", "", "src/./x"])("путь %j в changed_paths не подтверждает применимость", (bad) => {
    const r = reassess(make(), { ...same, candidate_sha: "c2", changed_paths: [bad] });
    expect(r.applicability).toBe("needs_review");
    expect(r.applicability_reason).toContain("diff_invalid");
  });

  it("current с подложенным reaffirmation и ИНЫМИ эталонами: сравнение идёт с запуском, а не с подложенным", () => {
    const forgedDecision = { ...makeReaffirmed().reaffirmation, contract_rev_id: "contract-rev-8", test_version: "test-v6", env_fingerprint: "bb-9" } as NonNullable<EvidenceRecord["reaffirmation"]>;
    const forged: EvidenceRecord = { ...make(), reaffirmation: forgedDecision };
    const v = assessApplicability(forged, { ...same, contract_rev_id: "contract-rev-8", test_version: "test-v6", env_fingerprint: "bb-9" });
    expect(v.reasons).toEqual(["contract_rev_id", "env_fingerprint", "test_version"]);
  });
});

describe("reaffirm: решение ревьюера", () => {
  const stale = () => reassess(make(), { ...same, candidate_sha: "def5678", changed_paths: ["src/core/quality/a.ts"] });
  const facts: ChangeFacts = { ...same, candidate_sha: "def5678", changed_paths: ["src/core/quality/a.ts"] };
  const req = { reviewer: { id: "reviewer-1" }, taskAuthor: { id: "author-1" }, reason: "правка комментария не меняет проверенное свойство", at: 3000, facts };

  it("ревьюер, не автор, с обоснованием → reaffirmed с полным решением", () => {
    const r = reaffirm(stale(), req);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.applicability).toBe("reaffirmed");
      expect(r.value.applicability_reason).toBe("правка комментария не меняет проверенное свойство");
      expect(r.value.assessed_candidate).toBe("def5678");
      expect(r.value.reaffirmation).toEqual({
        by: "reviewer-1", at: 3000, reason: "правка комментария не меняет проверенное свойство", at_commit: "def5678", evidence_id: "ev-1",
        contract_rev_id: "contract-rev-7", env_fingerprint: "bb-1.2.3", test_version: "test-v5",
      });
      expect(validateEvidence(r.value).ok).toBe(true);
    }
  });

  it("автор задачи → separation_violation, запись не меняется", () => {
    expect(reaffirm(stale(), { ...req, reviewer: { id: "author-1" } })).toMatchObject({ ok: false, error: { code: "separation_violation" } });
  });

  it("пустое обоснование и нецелое время отклонены", () => {
    expect(reaffirm(stale(), { ...req, reason: "  " })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
    expect(reaffirm(stale(), { ...req, at: 1.5 })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
  });

  it("подтвердить можно только needs_review", () => {
    for (const ev of [make(), make({ applicability: "superseded", superseded_by: "e2" }), makeReaffirmed()]) {
      expect(reaffirm(ev, req)).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
    }
  });

  it("diff от чужой базы или без кандидата не годится для подтверждения", () => {
    expect(reaffirm(stale(), { ...req, facts: { ...facts, base_sha: "other999" } })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
    expect(reaffirm(stale(), { ...req, facts: { ...facts, candidate_sha: " " } })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
  });

  it("нет данных об авторе или ревьюере → snapshot_unavailable (fail-closed)", () => {
    expect(reaffirm(stale(), { ...req, taskAuthor: { id: "" } })).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
    expect(reaffirm(stale(), { ...req, reviewer: { id: " " } })).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  });

  it.each(["contract_rev_id", "env_fingerprint", "test_version"])("пустой эталон %s в фактах подтверждения → отказ (T592-02), успешный результат всегда проходит восстановление", (field) => {
    for (const bad of ["", "  "]) {
      expect(reaffirm(stale(), { ...req, facts: { ...facts, [field]: bad } })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
    }
    const ok = reaffirm(stale(), req);
    expect(ok.ok && validateEvidence(ok.value).ok).toBe(true);
  });

  it("два цикла подтверждения подряд: база переносится на проверенный снимок (T592-05)", () => {
    const first = reaffirm(stale(), req);
    if (!first.ok) throw new Error("first");
    const toC = { ...same, base_sha: "def5678", candidate_sha: "cand-C", changed_paths: ["src/core/quality/a.ts"] };
    const again = reassess(first.value, toC);
    expect(again.applicability).toBe("needs_review");
    const second = reaffirm(again, { ...req, at: 4000, facts: toC });
    expect(second).toMatchObject({ ok: true, value: { applicability: "reaffirmed", assessed_candidate: "cand-C", reaffirmation: { at: 4000, at_commit: "cand-C" } } });
    expect(reaffirm(again, { ...req, facts: { ...toC, base_sha: "abc1234" } })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
    expect(reaffirm(again, { ...req, facts: { ...toC, base_sha: "other999" } })).toMatchObject({ ok: false, error: { code: "invalid_reaffirmation" } });
  });

  it("совпадение профиля или попытки с автором — тоже автор (T592-07)", () => {
    const sameProfile = { ...req, reviewer: { id: "other", profile_id: "p-1" }, taskAuthor: { id: "author-1", profile_id: "p-1" } };
    expect(reaffirm(stale(), sameProfile)).toMatchObject({ ok: false, error: { code: "separation_violation" } });
    const sameAttempt = { ...req, reviewer: { id: "other", attempt_id: "a-1" }, taskAuthor: { id: "author-1", attempt_id: "a-1" } };
    expect(reaffirm(stale(), sameAttempt)).toMatchObject({ ok: false, error: { code: "separation_violation" } });
  });

  it("повторная проверка reaffirmed сравнивает с фактами подтверждения", () => {
    const r = reaffirm(stale(), { ...req, facts: { ...facts, contract_rev_id: "contract-rev-8" } });
    if (!r.ok) throw new Error("expected ok");
    const next = { ...same, base_sha: "def5678", candidate_sha: "def5678", contract_rev_id: "contract-rev-8" };
    expect(reassess(r.value, next)).toBe(r.value);
    expect(reassess(r.value, { ...next, test_version: "test-v6" }).applicability).toBe("needs_review");
  });
});

describe("supersede и отбор по применимости", () => {
  it("supersede ставит superseded и ссылку на замену", () => {
    expect(supersede(make(), "ev-2")).toMatchObject({ applicability: "superseded", superseded_by: "ev-2" });
  });

  const target = { candidate_sha: "abc1234", task_ids: ["task-1"] };

  it("отбор допускает только current и reaffirmed (с решением) своей задачи и кандидата, не судя о готовности релиза", () => {
    const ok1 = make({ id: "a" });
    const ok2 = makeReaffirmed({ id: "b", assessed_candidate: "abc1234", reaffirmation: { ...(reaffirmedEvidenceInput().reaffirmation as object), evidence_id: "b" } });
    expect(checkApplicabilityForRelease([ok1, ok2], target)).toEqual({ ok: true, value: ["a", "b"] });
    const bad = [ok1, make({ id: "c", applicability: "needs_review" }), make({ id: "d", applicability: "superseded", superseded_by: "e" })];
    expect(checkApplicabilityForRelease(bad, target)).toMatchObject({ ok: false, error: { code: "release_evidence_not_current", fields: ["c", "d"] } });
  });

  it("reaffirmed без решения, без флага simulated, чужой кандидат, чужая задача, пустой предмет — не допущены (T591-01)", () => {
    const noDecision = reaffirmedEvidenceInput({ id: "n", assessed_candidate: "abc1234" });
    delete noDecision.reaffirmation;
    const noSim = validEvidenceInput({ id: "s" });
    delete noSim.simulated;
    const stale = make({ id: "t", source_commit: "old0001" });
    const foreign = make({ id: "f", task_id: "task-9" });
    const records = [noDecision, noSim, stale, foreign].map((r) => r as unknown as EvidenceRecord);
    for (const r of records) {
      expect(checkApplicabilityForRelease([r], target)).toMatchObject({ ok: false, error: { code: "release_evidence_not_current" } });
    }
    expect(checkApplicabilityForRelease([make()], { ...target, candidate_sha: "" })).toMatchObject({ ok: false });
    expect(checkApplicabilityForRelease([make()], { ...target, task_ids: [] })).toMatchObject({ ok: false });
  });

  it("пустой набор не годится (пустая истина не доказательство)", () => {
    expect(checkApplicabilityForRelease([], target)).toMatchObject({ ok: false, error: { code: "release_evidence_empty" } });
  });
});

describe("markNeedsReview: порт для P5-05 принимает готовые снимки фактов", () => {
  it("возвращает только изменённые записи", () => {
    const a = make({ id: "a", covers_paths: ["src/x.ts"] });
    const b = make({ id: "b", covers_paths: ["src/y.ts"] });
    const facts = { ...same, changed_paths: ["src/x.ts"] };
    const out = markNeedsReview([{ record: a, facts }, { record: b, facts }]);
    expect(out.map((e) => [e.id, e.applicability])).toEqual([["a", "needs_review"]]);
  });
});
