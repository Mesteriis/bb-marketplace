import { afterEach, expect, it } from "vitest";
import { readPipelineForecastFacts } from "../src/core/application/forecast/pipeline-facts.ts";
import { pipelineInputs } from "../src/core/application/forecast/pipeline-inputs.ts";
import { readCardsView } from "../src/core/application/view/pipeline-board.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import { deadlineAfterWait, patchCard, patchRun, readRun, setRunState, setSeatWait } from "../src/core/orchestration/pipeline/store.ts";
import { rememberChangeAlternatives, retireChangeQuestion } from "../src/core/storage/change-alternatives.ts";
import { insertPipelineChange } from "../src/core/storage/pipeline-changes.ts";
import { closeByDecision } from "../src/core/storage/questions.ts";
import { offerRequirementChoice, retireRequirementChoice } from "../src/core/storage/requirement-choice.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";

let w: ReturnType<typeof forecastWorld>;
let seq = 0;
afterEach(() => w.st.close());

const context = (now: number) => ({ now, actor: { kind: "system" as const, id: "pipeline" },
  originNodeId: "n1", correlationId: "choice", newId: () => `choice-event-${++seq}` });
const clock = () => readRun(w.st.port, "c1")!;

function offer(now: number, id = "00000000-0000-7000-8000-000000000001") {
  const preview = (title: string, previewHash: string) => ({ v: 1, kind: "requirements", requirements: [
    { id: "R1", title, check: "Открыть", expected: title },
  ], changes: [], previewHash, scenarios: [], forecast: { status: "unknown", reason: "no_plan" } });
  const stored = w.uow.run(tx => {
    insertPipelineChange(tx, { commandId: id, runId: "c1", now, sourceTs: now, actor: "owner",
      source: { kind: "panel", actorId: "owner" }, text: "Уточни доступ к архиву" });
    const form = rememberChangeAlternatives(tx, context(now), "c1", id, {
      v: 2, kind: "alternatives", reasonKind: "access", affectedR: ["R1"], recommendation: "mine", why: "Архив личный",
      alternatives: [{ id: "mine", label: "Вижу только я", consequence: "Личный доступ", preview: preview("Личный архив", "a") },
        { id: "team", label: "Видит вся команда", consequence: "Общий доступ", preview: preview("Общий архив", "b") }],
    });
    tx.run("UPDATE change_request SET state='awaiting_decision',impact_json=json_set(impact_json,'$.proposal',json(?)) WHERE id=?",
      [JSON.stringify(form), id]);
    return form;
  });
  if (!stored.ok || !stored.value) throw new Error("Вопрос не сохранён");
  return { id, questionId: stored.value.questionId };
}

it("исключает минуту снятого и две минуты отвеченного выбора, сохраняя десять минут работы", () => {
  w = forecastWorld(1);
  w.plan(1);
  const head = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  expect(w.uow.run(tx => {
    tx.run("UPDATE task SET phase='review' WHERE id='work-0'");
    patchCard(tx, "work-0", { head_commit: head }, { actor: "pipeline", now: 1 });
    return offerRequirementChoice(tx, context(1_000), "c1", { taskId: "work-0", round: 1, head }, [{
      reasonKind: "access", affectedR: ["R1"], recommendation: "mine", why: "Архив личный",
      alternatives: [{ id: "mine", label: "Вижу только я", consequence: "Личный доступ",
        patch: [{ id: "R1", title: "Личный архив", check: "Открыть", expected: "Вижу только я" }] },
      { id: "team", label: "Видит вся команда", consequence: "Общий доступ",
        patch: [{ id: "R1", title: "Общий архив", check: "Открыть", expected: "Видит вся команда" }] }],
    }], { basisInput: [] });
  })).toEqual({ ok: true, value: "opened" });
  expect(w.uow.run(tx => retireRequirementChoice(tx, context(61_000), "c1", "product_choice_stale")).ok).toBe(true);
  expect(clock()).toMatchObject({ paused_at: null, deadline_at: 43_260_001 });
  const second = offer(661_000, "00000000-0000-7000-8000-000000000002");
  expect(w.uow.run(tx => closeByDecision(tx, context(781_000), "c1", second.questionId, "decision")).ok).toBe(true);
  expect(clock()).toMatchObject({ paused_at: null, deadline_at: 43_380_001 });
});

it("после паузы и продолжения открытый вопрос сохраняет начало на неделю", () => {
  w = forecastWorld(1);
  const q = offer(1_000);
  expect(w.uow.run(tx => pipelineRunsPort.pause(tx, "c1", { actor: "owner", now: 61_000 })).ok).toBe(true);
  // Новый вызов получает только сохранённые факты, как после перезапуска.
  expect(w.uow.run(tx => pipelineRunsPort.resume(tx, "c1", { actor: "owner", now: 121_000 }))).toEqual({ ok: true, value: "running" });
  expect(clock()).toMatchObject({ paused_at: 1_000, deadline_at: 43_200_001 });
  expect(deadlineAfterWait(clock(), 604_801_000)).toBe(648_000_001);
  expect(w.uow.run(tx => closeByDecision(tx, context(604_801_000), "c1", q.questionId, "decision")).ok).toBe(true);
  expect(clock()).toMatchObject({ paused_at: null, deadline_at: 648_000_001 });
});

it("место, вопрос и повторное ожидание места образуют один интервал", () => {
  w = forecastWorld(1);
  w.uow.run(tx => setSeatWait(tx, "c1", true, 1_000));
  const q = offer(31_000);
  w.uow.run(tx => setSeatWait(tx, "c1", false, 61_000));
  expect(clock()).toMatchObject({ paused_at: 1_000, deadline_at: 43_200_001 });
  w.uow.run(tx => setSeatWait(tx, "c1", true, 91_000));
  w.uow.run(tx => closeByDecision(tx, context(121_000), "c1", q.questionId, "decision"));
  expect(clock()).toMatchObject({ paused_at: 1_000, deadline_at: 43_200_001 });
  w.uow.run(tx => setSeatWait(tx, "c1", false, 181_000));
  expect(clock()).toMatchObject({ paused_at: null, deadline_at: 43_380_001 });
});

it("выбор по изменению останавливает итог, а исполнение остаётся прогнозируемым", () => {
  w = forecastWorld(1);
  w.plan(1);
  offer(1_000);
  const run = readPipelineForecastFacts(w.st.port, { runIds: ["c1"], asOfMs: 2_000, allowed: () => true }).runs[0]!;
  const { blockers, input } = pipelineInputs(run, 2_000, true);
  expect(blockers).toContainEqual({ code: "waiting_owner", since: 1_000, stageKey: "end", step: "summary" });
  expect(input.gate).toBeUndefined();
  expect(input.cards.find(card => card.id === "work-0")?.steps[0]?.gate).toBeUndefined();
  expect(input.cards.find(card => card.stage_key === "end")?.steps).toMatchObject([
    { key: "summary", gate: { code: "waiting_owner", until_ms: null, conditional: true } },
  ]);
  expect(w.uow.run(tx => {
    const by = { actor: "pipeline", now: 1_500 };
    patchRun(tx, "c1", { wait_reason: "result_ready", wait_params: {}, wait_since: 1_500 }, by);
    setRunState(tx, "c1", "waiting_owner", by);
  }).ok).toBe(true);
  const presented = readPipelineForecastFacts(w.st.port, { runIds: ["c1"], asOfMs: 2_000, allowed: () => true }).runs[0]!;
  expect(pipelineInputs(presented, 2_000, true).input.ready_actual_ms).toBeUndefined();
});

it("считает выбор из другого доступного проекта, пока вопрос открыт", () => {
  w = forecastWorld(1);
  const q = offer(1_000);
  const read = (allowed: (id: string) => boolean) => readCardsView(w.st.port, { projectId: "p2" }, allowed, { now: 2_000 });
  expect.soft(read(() => true).otherQuestions).toBe(1);
  expect.soft(read(id => id === "p2").otherQuestions).toBe(0);
  w.uow.run(tx => retireChangeQuestion(tx, context(1_500), "c1", q.id, "change_reanalysis"));
  expect(read(() => true).otherQuestions).toBe(0);
});
