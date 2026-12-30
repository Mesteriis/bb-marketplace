// P7-05: критерии приёмки (A28), единый предикат evidence_complete (data-schema.md §0b.3), связи blocks (T398-B).
import { describe, expect, it } from "vitest";
import { reaffirmedEvidenceInput, validEvidenceInput } from "../../../tests/support/quality-evidence.ts";
import { type EvidenceRecord, validateEvidence } from "./evidence.ts";
import {
  applyCriterionChange, blockerSatisfied, type Criterion, evidenceComplete, evidenceCompleteProjection, missingEvidence,
  type TaskEvidenceView,
} from "./criteria.ts";

const mk = (input: Record<string, unknown>): EvidenceRecord => {
  const r = validateEvidence(input);
  if (!r.ok) throw new Error(`fixture invalid: ${JSON.stringify(r.error)}`);
  return r.value;
};
const ev = (over: Record<string, unknown> = {}): EvidenceRecord => mk(validEvidenceInput(over));
const crit = (over: Partial<Criterion> = {}): Criterion => ({ id: "c1", task_id: "task-1", text: "Работает", version: 1, mandatory: true, changed_by: null, ...over });
const ctx = { retired: [], actor: { id: "reviewer-1" }, taskAuthor: { id: "author-1" } };
const dec = (over: Record<string, unknown> = {}) => ({ id: "dec-9", criterion_id: "c1", criterion_version: 1, action: "remove" as const, ...over });

describe("applyCriterionChange: критерии меняет не автор задачи", () => {
  it("добавление не автором: версия 1, changed_by — субъект", () => {
    const r = applyCriterionChange([], { op: "add", criterion: { id: "c1", task_id: "task-1", text: "Работает", mandatory: true } }, ctx);
    expect(r).toEqual({ ok: true, value: { criteria: [crit({ changed_by: "reviewer-1" })] } });
  });

  it("автор задачи не меняет критерии → separation_violation, список не тронут", () => {
    const list = [crit()];
    const r = applyCriterionChange(list, { op: "edit", id: "c1", text: "Новое" }, { ...ctx, actor: { id: "author-1" } });
    expect(r).toMatchObject({ ok: false, error: { code: "separation_violation" } });
    expect(list[0]?.text).toBe("Работает");
  });

  it("неизвестен автор задачи или субъект → snapshot_unavailable", () => {
    expect(applyCriterionChange([crit()], { op: "edit", id: "c1", text: "x" }, { ...ctx, taskAuthor: { id: "" } })).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
    expect(applyCriterionChange([crit()], { op: "edit", id: "c1", text: "x" }, { ...ctx, actor: { id: "" } })).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  });

  it("правка текста поднимает версию на 1", () => {
    const r = applyCriterionChange([crit({ version: 3 })], { op: "edit", id: "c1", text: "Новое условие" }, ctx);
    expect(r).toEqual({ ok: true, value: { criteria: [crit({ version: 4, text: "Новое условие", changed_by: "reviewer-1" })] } });
  });

  it("пустой текст, неизвестный id и дубль отклонены", () => {
    expect(applyCriterionChange([crit()], { op: "edit", id: "c1", text: " " }, ctx)).toMatchObject({ ok: false, error: { code: "invalid_criterion" } });
    expect(applyCriterionChange([crit()], { op: "edit", id: "zz", text: "x" }, ctx)).toMatchObject({ ok: false, error: { code: "criterion_not_found" } });
    expect(applyCriterionChange([crit()], { op: "add", criterion: { id: "c1", task_id: "task-1", text: "дубль", mandatory: true } }, ctx)).toMatchObject({ ok: false, error: { code: "invalid_criterion" } });
  });

  it("критерий без решения не удаляется", () => {
    const list = [crit()];
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, ctx)).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, { ...ctx, decision: dec({ id: "  " }) })).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
  });

  it("решение о другом критерии или другом действии не разрешает удаление (T542-07)", () => {
    const list = [crit()];
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, { ...ctx, decision: dec({ criterion_id: "c2" }) })).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, { ...ctx, decision: dec({ action: "weaken" }) })).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
  });

  it("решение о прежней редакции критерия не удаляет новую (T592-06)", () => {
    const list = [crit({ version: 2 })];
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, { ...ctx, decision: dec({ criterion_version: 1 }) })).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, { ...ctx, decision: dec({ criterion_version: undefined }) })).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
    expect(applyCriterionChange(list, { op: "remove", id: "c1" }, { ...ctx, decision: dec({ criterion_version: 2 }) }).ok).toBe(true);
    const weaken = applyCriterionChange(list, { op: "edit", id: "c1", mandatory: false }, { ...ctx, decision: dec({ action: "weaken", criterion_version: 1 }) });
    expect(weaken).toMatchObject({ ok: false, error: { code: "criterion_weakening_requires_decision" } });
  });

  it("совпадение профиля или попытки с автором задачи — тоже автор (T592-07)", () => {
    const edit = { op: "edit", id: "c1", text: "x" } as const;
    const withAuthor = { retired: [], actor: { id: "other", profile_id: "p-1" }, taskAuthor: { id: "author-1", profile_id: "p-1" } };
    expect(applyCriterionChange([crit()], edit, withAuthor)).toMatchObject({ ok: false, error: { code: "separation_violation" } });
    const byAttempt = { retired: [], actor: { id: "other", attempt_id: "a-1" }, taskAuthor: { id: "author-1", attempt_id: "a-1" } };
    expect(applyCriterionChange([crit()], edit, byAttempt)).toMatchObject({ ok: false, error: { code: "separation_violation" } });
    const different = { retired: [], actor: { id: "other", profile_id: "p-2" }, taskAuthor: { id: "author-1", profile_id: "p-1" } };
    expect(applyCriterionChange([crit()], edit, different).ok).toBe(true);
  });

  it("повторное создание критерия с прежним ID продолжает версию из истории удалений (T592-01)", () => {
    const add = { op: "add", criterion: { id: "c1", task_id: "task-1", text: "Другое требование", mandatory: true } } as const;
    const r = applyCriterionChange([], add, { ...ctx, retired: [{ id: "c1", version: 1 }, { id: "c1", version: 3 }, { id: "zz", version: 9 }] });
    expect(r).toMatchObject({ ok: true, value: { criteria: [{ id: "c1", version: 4, text: "Другое требование" }] } });
    expect(applyCriterionChange([], add, ctx)).toMatchObject({ ok: true, value: { criteria: [{ version: 1 }] } });
  });

  it("с решением на этот критерий он удаляется, запись об удалении называет решение", () => {
    const r = applyCriterionChange([crit(), crit({ id: "c2" })], { op: "remove", id: "c1" }, { ...ctx, decision: dec() });
    expect(r).toEqual({ ok: true, value: { criteria: [crit({ id: "c2" })], removed: { criterion: crit(), decision_id: "dec-9" } } });
  });

  it("обязательный → необязательный требует решения именно об ослаблении этого критерия", () => {
    const change = { op: "edit", id: "c1", mandatory: false } as const;
    expect(applyCriterionChange([crit()], change, ctx)).toMatchObject({ ok: false, error: { code: "criterion_weakening_requires_decision" } });
    expect(applyCriterionChange([crit()], change, { ...ctx, decision: dec() })).toMatchObject({ ok: false, error: { code: "criterion_weakening_requires_decision" } });
    expect(applyCriterionChange([crit()], change, { ...ctx, decision: dec({ action: "weaken", criterion_id: "c2" }) })).toMatchObject({ ok: false, error: { code: "criterion_weakening_requires_decision" } });
    const r = applyCriterionChange([crit()], change, { ...ctx, decision: dec({ action: "weaken" }) });
    expect(r).toEqual({ ok: true, value: { criteria: [crit({ mandatory: false, version: 2, changed_by: "reviewer-1" })] } });
  });
});

describe("evidenceComplete: единый предикат", () => {
  const link = (record: EvidenceRecord, ...ids: Array<[string, number]>) => ({ record, covers: ids.map(([criterion_id, criterion_version]) => ({ criterion_id, criterion_version, criterion_text: "Работает" })) });
  const view = (criteria: Criterion[], evidence: TaskEvidenceView["evidence"]): TaskEvidenceView => ({ task_id: "task-1", candidate_sha: "abc1234", criteria, evidence });

  it("при 0 критериев — false, и при отсутствии обязательных — false", () => {
    expect(evidenceComplete(view([], []))).toBe(false);
    expect(evidenceComplete(view([crit({ mandatory: false })], [link(ev(), ["c1", 1])]))).toBe(false);
  });

  it("обязательный критерий без доказательства → false, недостающие перечислены", () => {
    const task = view([crit(), crit({ id: "c2" })], [link(ev(), ["c1", 1])]);
    expect(evidenceComplete(task)).toBe(false);
    expect(missingEvidence(task)).toEqual(["c2"]);
  });

  it("verified_by_run + pass + current по каждому обязательному → true", () => {
    const task = view([crit(), crit({ id: "c2" })], [link(ev({ id: "e1" }), ["c1", 1]), link(ev({ id: "e2" }), ["c2", 1])]);
    expect(evidenceComplete(task)).toBe(true);
    expect(missingEvidence(task)).toEqual([]);
  });

  it("одно доказательство может покрывать несколько критериев", () => {
    expect(evidenceComplete(view([crit(), crit({ id: "c2" })], [link(ev(), ["c1", 1], ["c2", 1])]))).toBe(true);
  });

  it.each([
    ["уровень found_in_code", { level: "found_in_code" }],
    ["уровень claimed", { level: "claimed" }],
    ["результат fail", { result: "fail", log_ref: "artifact://x" }],
    ["результат not_run", { result: "not_run", log_ref: null }],
    ["применимость needs_review", { applicability: "needs_review" }],
    ["применимость superseded", { applicability: "superseded", superseded_by: "e9" }],
  ])("%s не засчитывается", (_name, over) => {
    expect(evidenceComplete(view([crit()], [link(ev(over), ["c1", 1])]))).toBe(false);
  });

  it("подтверждённая запись (reaffirmed) для готовности не годится, только current", () => {
    expect(evidenceComplete(view([crit()], [link(mk(reaffirmedEvidenceInput()), ["c1", 1])]))).toBe(false);
  });

  it("если есть и негодное, и годное доказательство, критерий закрыт годным", () => {
    expect(evidenceComplete(view([crit()], [link(ev({ id: "e1", result: "fail" }), ["c1", 1]), link(ev({ id: "e2" }), ["c1", 1])]))).toBe(true);
  });

  it("доказательство, связанное с другим критерием, не закрывает этот", () => {
    expect(evidenceComplete(view([crit()], [link(ev(), ["other", 1])]))).toBe(false);
  });

  // T541-01: имитация не закрывает обязательный критерий ни одного вида (одна таблица допустимости).
  it("имитированное доказательство не закрывает обязательный критерий", () => {
    expect(evidenceComplete(view([crit()], [link(ev({ simulated: true }), ["c1", 1])]))).toBe(false);
    expect(evidenceComplete(view([crit({ obligation_kind: "М" })], [link(ev({ simulated: true }), ["c1", 1])]))).toBe(false);
  });

  // Мутация QA №18: чужой criterion_id при current + simulated + М не должен закрывать критерий.
  it("имитация со связью с другим критерием не закрывает этот", () => {
    expect(evidenceComplete(view([crit({ obligation_kind: "М" })], [link(ev({ simulated: true }), ["other", 1])]))).toBe(false);
    expect(evidenceComplete(view([crit({ obligation_kind: "М" })], [link(ev(), ["other", 1])]))).toBe(false);
  });

  // T592-01 / T591-02: удалить и создать заново с тем же ID и другим текстом — прежний pass не годится ни при какой версии.
  it("критерий, созданный заново с прежним ID и другим текстом, не наследует прежний pass", () => {
    const old = [link(ev(), ["c1", 1])];
    const removed = applyCriterionChange([crit()], { op: "remove", id: "c1" }, { ...ctx, decision: dec() });
    if (!removed.ok) throw new Error("remove failed");
    const readded = applyCriterionChange(removed.value.criteria, { op: "add", criterion: { id: "c1", task_id: "task-1", text: "Совсем другое", mandatory: true } }, ctx);
    if (!readded.ok) throw new Error("add failed");
    expect(readded.value.criteria[0]?.version).toBe(1);
    expect(evidenceComplete(view([...readded.value.criteria], old))).toBe(false);
    const withHistory = applyCriterionChange([], { op: "add", criterion: { id: "c1", task_id: "task-1", text: "Совсем другое", mandatory: true } }, { ...ctx, retired: [{ id: "c1", version: 1 }] });
    if (!withHistory.ok) throw new Error("add failed");
    expect(withHistory.value.criteria[0]?.version).toBe(2);
    expect(evidenceComplete(view([...withHistory.value.criteria], old))).toBe(false);
  });

  it("то же содержимое под тем же номером — тот же критерий (идентичность по тексту)", () => {
    expect(evidenceComplete(view([crit({ text: "Работает" })], [link(ev(), ["c1", 1])]))).toBe(true);
    expect(evidenceComplete(view([crit({ text: "Работает иначе" })], [link(ev(), ["c1", 1])]))).toBe(false);
  });

  // Сырые снимки: отсутствующее — не «совпало».
  it("пропущенные поля снимка не дают готовности (undefined !== доказано)", () => {
    const raw = (c: unknown, covers: unknown) => ({ task_id: "task-1", candidate_sha: "abc1234", criteria: [c], evidence: [{ record: ev(), covers }] }) as unknown as TaskEvidenceView;
    const goodCover = [{ criterion_id: "c1", criterion_version: 1, criterion_text: "Работает" }];
    expect(evidenceComplete(raw(crit(), goodCover))).toBe(true);
    expect(evidenceComplete(raw({ ...crit(), version: undefined }, [{ criterion_id: "c1", criterion_text: "Работает" }]))).toBe(false);
    expect(evidenceComplete(raw({ ...crit(), id: undefined }, [{ criterion_version: 1, criterion_text: "Работает" }]))).toBe(false);
    expect(evidenceComplete(raw({ ...crit(), text: undefined }, [{ criterion_id: "c1", criterion_version: 1 }]))).toBe(false);
    expect(evidenceComplete(raw(crit(), undefined))).toBe(false);
    expect(evidenceComplete(raw({ ...crit(), version: 0 }, [{ criterion_id: "c1", criterion_version: 0, criterion_text: "Работает" }]))).toBe(false);
    expect(evidenceComplete(raw({ ...crit(), id: "" }, [{ criterion_id: "", criterion_version: 1, criterion_text: "Работает" }]))).toBe(false);
  });

  it("критерий без поля mandatory считается обязательным, а не исчезает из проверки", () => {
    const noFlag = { ...crit({ id: "c2" }), mandatory: undefined } as unknown as Criterion;
    const task = view([crit(), noFlag], [link(ev(), ["c1", 1])]);
    expect(missingEvidence(task)).toEqual(["c2"]);
    expect(evidenceComplete(task)).toBe(false);
  });

  it("повторяющийся ID критерия не доказан: оба числятся недостающими", () => {
    const task = view([crit(), crit({ text: "Дубль" })], [link(ev(), ["c1", 1])]);
    expect(missingEvidence(task)).toEqual(["c1", "c1"]);
  });

  // Мутация QA №40: чужая задача только у критерия.
  it("критерий из чужой задачи при своих записи и снимке не закрывается", () => {
    expect(evidenceComplete(view([crit({ task_id: "task-OTHER" })], [link(ev(), ["c1", 1])]))).toBe(false);
  });

  // T541-03: доказательство другой задачи с совпавшим criterion_id.
  it("доказательство другой задачи не закрывает критерий (совпавший id критерия)", () => {
    expect(evidenceComplete(view([crit()], [link(ev({ task_id: "task-OTHER" }), ["c1", 1])]))).toBe(false);
  });

  it("критерий из чужой задачи в снимке не закрывается, даже со своим доказательством", () => {
    const foreign = crit({ task_id: "task-OTHER" });
    expect(evidenceComplete(view([foreign], [link(ev({ task_id: "task-OTHER" }), ["c1", 1])]))).toBe(false);
  });

  // T541-02: смена версии критерия сбрасывает прежний pass.
  it("после правки критерия прежний pass для прежней версии не закрывает новую", () => {
    const before = [crit()];
    const links = [link(ev(), ["c1", 1])];
    expect(evidenceComplete(view(before, links))).toBe(true);
    const edited = applyCriterionChange(before, { op: "edit", id: "c1", text: "Совсем другое требование" }, ctx);
    if (!edited.ok) throw new Error("edit failed");
    expect(edited.value.criteria[0]?.version).toBe(2);
    expect(evidenceComplete(view([...edited.value.criteria], links))).toBe(false);
    expect(missingEvidence(view([...edited.value.criteria], links))).toEqual(["c1"]);
    const fresh = { record: ev(), covers: [{ criterion_id: "c1", criterion_version: 2, criterion_text: "Совсем другое требование" }] };
    expect(evidenceComplete(view([...edited.value.criteria], [fresh]))).toBe(true);
  });

  // T542-01: свежесть относительно кандидата.
  it("доказательство, проверенное для другого кандидата, не закрывает критерий", () => {
    const stale = ev({ source_commit: "old0001" });
    expect(evidenceComplete(view([crit()], [link(stale, ["c1", 1])]))).toBe(false);
    const advanced = { ...stale, assessed_candidate: "abc1234" };
    expect(evidenceComplete(view([crit()], [link(advanced, ["c1", 1])]))).toBe(true);
  });

  it("неизвестный кандидат в снимке → false", () => {
    expect(evidenceComplete({ ...view([crit()], [link(ev(), ["c1", 1])]), candidate_sha: " " })).toBe(false);
  });

  it("снимок без task_id → false", () => {
    expect(evidenceComplete({ ...view([crit()], [link(ev(), ["c1", 1])]), task_id: "" })).toBe(false);
  });

  it("проекция для подписи статуса: признак и недостающие критерии", () => {
    expect(evidenceCompleteProjection(view([crit(), crit({ id: "c2" })], [link(ev(), ["c1", 1])]))).toEqual({ evidence_complete: false, missing: ["c2"] });
    expect(evidenceCompleteProjection(view([crit()], [link(ev(), ["c1", 1])]))).toEqual({ evidence_complete: true, missing: [] });
    expect(evidenceCompleteProjection(view([], []))).toEqual({ evidence_complete: false, missing: [] });
  });
});

describe("blockerSatisfied: отмена без доказательства не снимает blocks (T398-B)", () => {
  it("cancelled без evidence pass не разрешает зависимое действие", () => {
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [])).toBe("unresolved");
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev({ result: "fail" })])).toBe("unresolved");
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev({ applicability: "needs_review" })])).toBe("unresolved");
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev({ applicability: "superseded", superseded_by: "e2" })])).toBe("unresolved");
  });

  it("заявление, чтение кода и имитация живой проверки не снимают блокировку", () => {
    for (const over of [{ level: "claimed" }, { level: "found_in_code" }, { level: "unverified" }, { simulated: true }]) {
      expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev(over)])).toBe("unresolved");
    }
  });

  it("доказательство другой задачи не снимает блокировку этого блокера", () => {
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev({ task_id: "task-OTHER" })])).toBe("unresolved");
  });

  it("живое evidence pass (current или reaffirmed) своей задачи снимает блокировку", () => {
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev()])).toBe("resolved");
    expect(blockerSatisfied("blocks", "task-1", "def5678", [mk(reaffirmedEvidenceInput())])).toBe("resolved");
  });

  it("блокировка снимается только для целевого кандидата блокера (T592-08)", () => {
    expect(blockerSatisfied("blocks", "task-1", "cand-OTHER", [ev()])).toBe("unresolved");
    expect(blockerSatisfied("blocks", "task-1", "", [ev()])).toBe("unresolved");
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [ev({ assessed_candidate: "cand-OTHER" })])).toBe("unresolved");
  });

  it("reaffirmed без решения ревьюера не снимает блокировку (T591-01)", () => {
    const noDecision = reaffirmedEvidenceInput();
    delete noDecision.reaffirmation;
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [noDecision as unknown as EvidenceRecord])).toBe("unresolved");
  });

  it("запись без флага simulated не считается живой (снимок вне типов)", () => {
    const raw = ev() as unknown as Record<string, unknown>;
    const { simulated: _drop, ...noFlag } = raw;
    expect(blockerSatisfied("blocks", "task-1", "abc1234", [noFlag as unknown as EvidenceRecord])).toBe("unresolved");
  });

  it("discovered_from в этой проверке не участвует", () => {
    expect(blockerSatisfied("discovered_from", "task-1", "abc1234", [])).toBe("not_applicable");
  });
});

describe("P3B-13 (К5): владелец с доказательством меняет критерии своей задачи", () => {
  const own = { retired: [], actor: { id: "author-1" }, taskAuthor: { id: "author-1" } };
  const edit = { op: "edit", id: "c1", text: "Новое" } as const;

  it("с признаком проверенного доказательства — критерий изменён", () => {
    const r = applyCriterionChange([crit()], edit, { ...own, ownerProofVerified: true });
    expect(r).toMatchObject({ ok: true, value: { criteria: [{ id: "c1", text: "Новое", version: 2 }] } });
  });

  it.each([["поля нет", {}], ["false", { ownerProofVerified: false }]])("%s → separation_violation, список не тронут", (_name, extra) => {
    const list = [crit()];
    expect(applyCriterionChange(list, edit, { ...own, ...extra })).toMatchObject({ ok: false, error: { code: "separation_violation" } });
    expect(list[0]?.text).toBe("Работает");
  });

  it("с признаком и пустым идентификатором автора — snapshot_unavailable", () => {
    expect(applyCriterionChange([crit()], edit, { ...own, actor: { id: "" }, ownerProofVerified: true }))
      .toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  });
});
