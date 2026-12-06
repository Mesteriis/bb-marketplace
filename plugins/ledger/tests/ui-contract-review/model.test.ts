// The state line of «Юридическая оценка»: each run status says what goes on and what the owner can do.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ContractReviewView } from "../../src/core/contract-review/contract.ts";
import { paragraphs, statusLine } from "../../src/ui/contract-review/model.ts";

const base: ContractReviewView = { contractId: "c1", file: { id: "f1", name: "a.pdf", sha256: "0".repeat(64) }, current: null, queuePosition: null,
  assessment: null, versions: [], runs: [], profile: { ownerRole: "provider", counterpartyKind: "company" }, hidesNumbers: true, actions: { assess: true, again: false, retry: false } };
const run = (status: NonNullable<ContractReviewView["current"]>["status"], notes: string[] = [], reviewMissing = false) => ({ ...base, current: {
  id: "00000000-0000-4000-8000-000000000001", contractId: "c1", fileId: "f1", sha256: "0".repeat(64), trigger: "upload" as const, status, queuedAt: "2026-12-06T10:00:00.000Z",
  startedAt: null, finishedAt: null, assessmentId: null, rejected: [], notes, reviewMissing, fileName: "a.pdf" } });

test("строка состояния по статусам запуска", () => {
  assert.deepEqual(statusLine({ ...base, file: null }), { label: "Нет файла", tone: "info", working: false,
    text: "Приложите подписанный файл договора (PDF с текстом или DOCX) к версии: оценка поставится в очередь сама." });
  assert.equal(statusLine({ ...run("queued"), queuePosition: 3 })?.text, "Оценка ждёт очереди: перед ней 2.");
  assert.deepEqual([statusLine(run("assessing"))?.label, statusLine(run("assessing"))?.working], ["Идёт оценка", true]);
  assert.equal(statusLine(run("reviewing"))?.label, "Проверяется");
  assert.equal(statusLine(run("done", [], true))?.text, "Готово, но проверка не состоялась: вердиктов проверяющего нет.");
  assert.deepEqual([statusLine(run("no_text"))?.label, statusLine(run("no_text"))?.tone], ["В файле нет текста", "warning"]);
  assert.equal(statusLine(run("model_unavailable", ["Модель оценки claude-fable-5-2 (claude-code) недоступна: провайдер её не предлагает."]))?.text,
    "Модель оценки claude-fable-5-2 (claude-code) недоступна: провайдер её не предлагает.");
  assert.deepEqual([statusLine(run("not_accepted"))?.label, statusLine(run("not_accepted"))?.text], ["Не принята",
    "Оценка не принята: проверка цитат отклонила все её пункты."]);
  assert.deepEqual([statusLine(run("failed", ["Тред оценщика завершил работу, не сдав оценку."]))?.label, statusLine(run("expired"))?.tone], ["Не удалось", "error"]);
});

test("абзацы «Простыми словами»", () => {
  assert.deepEqual(paragraphs("Первый.\n\n  Второй.\n\n\n"), ["Первый.", "Второй."]);
});

test("проверка 3: «Не принята» называет настоящую причину — пустой ответ или отклонённые цитаты", () => {
  const notAccepted = (reason: "empty" | "all_rejected", previous: boolean) => {
    const view = run("not_accepted", ["Оценка не принята: пустой ответ (ни одного условия, риска и пункта протокола). Текущей остаётся прежняя версия."]);
    return statusLine({ ...view, current: { ...view.current, notAcceptedReason: reason }, assessment: previous ? ({ id: "a" } as never) : null })?.text;
  };
  assert.equal(notAccepted("empty", false), "Оценка не принята: модель прислала пустой ответ — ни одного условия, риска и пункта протокола.");
  assert.equal(notAccepted("empty", true), "Новая оценка не принята: модель прислала пустой ответ — ни одного условия, риска и пункта протокола. Показана прежняя версия.");
  assert.equal(notAccepted("all_rejected", false), "Оценка не принята: проверка цитат отклонила все её пункты.");
  assert.equal(notAccepted("all_rejected", true), "Новая оценка не принята: проверка цитат отклонила все её пункты. Показана прежняя версия.");
});
