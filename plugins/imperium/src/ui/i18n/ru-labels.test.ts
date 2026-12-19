import { describe, expect, it } from "vitest";
import { ru } from "./ru.ts";

// Texts copied by hand from docs/glossary.md §1.1–§1.3, §2, §3 and data-schema.md §0b.1 (labels).
// Never computed from the catalogue: a swapped or reworded label must turn this test red.
const LITERALS: Record<string, string> = {
  "status.phase.inbox": "Входящие",
  "status.phase.analysis": "Анализ",
  "status.phase.ready": "Готово к работе",
  "status.phase.work": "Работа",
  "status.phase.review": "Проверка",
  "status.phase.accepted": "Принято",
  "status.phase.archived": "Архив",
  "status.phase.cancelled": "Отменена",

  "status.availability.runnable": "Готова к запуску",
  "status.availability.blocked": "Заблокирована",
  "status.availability.waiting_decision": "Ожидает решения",
  "status.availability.needs_context": "Нужен контекст",
  "status.availability.paused": "Приостановлена",
  "status.availability.unknown": "Состояние неизвестно",

  "status.execution.none": "Попыток нет",
  "status.execution.queued": "В очереди",
  "status.execution.dispatching": "Отправляется",
  "status.execution.running": "В работе",
  "status.execution.awaiting_input": "Ожидает ответа",
  "status.execution.stop_requested": "Остановка запрошена",
  "status.execution.stopped": "Остановлена",
  "status.execution.finished": "Завершена",
  "status.execution.failed_agent": "Ошибка агента",
  "status.execution.failed_infra": "Ошибка инфраструктуры",
  "status.execution.lost": "Связь потеряна",
  "status.execution.unknown": "Исход неизвестен",
  "status.execution.superseded": "Заменена",

  "status.blockReason.dependency_open": "Не завершена зависимость",
  "status.blockReason.decision_pending": "Ждёт решения владельца",
  "status.blockReason.context_missing": "Не хватает контекста",
  "status.blockReason.no_executor": "Нет подходящего исполнителя",
  "status.blockReason.node_unreachable": "Узел недоступен",
  "status.blockReason.node_incompatible": "Узел несовместим",
  "status.blockReason.node_draining": "Узел выводится из работы",
  "status.blockReason.model_unavailable": "Модель недоступна на узле",
  "status.blockReason.skill_missing": "Нет обязательного навыка",
  "status.blockReason.mcp_tool_missing": "Нет обязательного инструмента MCP",
  "status.blockReason.auth_expired": "Истекла авторизация сервиса",
  "status.blockReason.budget_exceeded": "Исчерпан лимит",
  "status.blockReason.paused_by_owner": "Приостановлено владельцем",
  "status.blockReason.paused_unverified": "Приостановлено (не подтверждено)",
  "status.blockReason.unknown_attempt_state": "Состояние прежней попытки неизвестно",
  "status.blockReason.acceptance_pending": "Нет независимой проверки",
  "status.blockReason.controller_unavailable": "Недоступен управляющий узел",
  "status.blockReason.policy_denied": "Запрещено политикой",
  "status.blockReason.config_violation": "Нарушена конфигурация",
  "status.blockReason.enforcement_unavailable": "Ограничения невозможно применить",
  "status.blockReason.node_quarantined": "Узел в карантине",
  "status.blockReason.approval_required": "Нужно подтверждение владельца",
  "status.blockReason.write_scope_conflict": "Конфликт областей записи",
  "status.blockReason.safe_mode": "Безопасный режим",

  "status.evidenceLevel.claimed": "Заявлено автором",
  "status.evidenceLevel.found_in_code": "Найдено в коде",
  "status.evidenceLevel.verified_by_run": "Проверено запуском",
  "status.evidenceLevel.unverified": "Не проверено",

  "status.evidenceResult.pass": "Пройдено",
  "status.evidenceResult.fail": "Не пройдено",
  "status.evidenceResult.not_run": "Не запускалось",
  "status.evidenceResult.blocked": "Проверка заблокирована",
  "status.evidenceResult.inconclusive": "Результат неясен",

  "status.eventConfidence.observed": "Наблюдено",
  "status.eventConfidence.reported": "Сообщено",
  "status.eventConfidence.reconciled": "Сверено",
  "status.eventConfidence.inferred": "Выведено",
  "status.eventConfidence.coalesced": "Объединено",
};

// R06 labels and service labels, data-schema.md §0b.1.
const LABELS: Record<string, string> = {
  "status.label.running": "В работе",
  "status.label.waiting_decision": "Ожидает решения",
  "status.label.blocked": "Заблокировано",
  "status.label.needs_context": "Нужен контекст",
  "status.label.review_missing": "Проверка не выполнена",
  "status.label.ready_for_acceptance": "Готов к приёмке",
  "status.label.unknown": "Состояние неизвестно",
  "status.label.lost": "Связь потеряна",
  "status.label.paused": "Приостановлена",
};

describe("label texts equal the glossary literals", () => {
  it("covers 65 dictionary values and 9 labels", () => {
    expect(Object.keys(LITERALS).length).toBe(65);
    expect(Object.keys(LABELS).length).toBe(9);
  });
  it.each(Object.entries({ ...LITERALS, ...LABELS }))("%s = «%s»", (key, text) => {
    expect(ru[key]).toBe(text);
  });
});
