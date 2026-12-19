import type { ApplicationKey } from "../../../core/i18n/keys/application.ts";

// Тексты результата команды. «Отправляется» — не «выполнено»: ожидание внешнего подтверждения не называется успехом (R04, R11).
// Оригинальный текст ошибки внешней системы сюда не подставляется: он показывается в диагностике как есть.
export const APPLICATION_RU: Record<ApplicationKey, string> = {
  "status.ok": "Сохранено",
  "status.pending": "Отправляется, ожидает подтверждения",
  "status.outcome_unknown": "Исход неизвестен: проверьте состояние и повторите действие",
  "error.invalid_envelope": "Команда составлена неверно и не принята",
  "error.unknown_operation": "Такой операции нет",
  "error.permission_denied": "Нет права на это действие",
  "error.rev_conflict": "Запись уже изменена кем-то другим: обновите данные и повторите действие",
  "error.adapter_rejected": "Внешняя система отклонила запрос",
  "error.invalid_argument": "Данные команды неверны и не сохранены",
  "error.constraint_violation": "Запись нарушает ограничение данных и не сохранена",
  "error.safe_mode": "Запись отключена: включён безопасный режим",
  "error.transaction_aborted": "База отменила операцию, изменения не сохранены: повторите действие",
  "error.internal_error": "Внутренняя ошибка: команда не выполнена, изменений нет. Повторите её; если ошибка повторится, сообщите разработчику.",
  "error.command_id_reused": "Идентификатор команды уже использован другой командой",
  "error.operation_failed": "Операция не выполнена из-за ошибки хранилища",
  "error.rev_unchecked": "Операция не сверила версию записи: команда отклонена, изменений нет",
  // Причины отказа права (`error.permission_denied`, params.reason).
  "permission.reason.unknown_action": "Такого действия нет в словаре прав",
  "permission.reason.unknown_action_for_subject": "Это действие не выдаётся такому субъекту",
  "permission.reason.assurance_too_low": "Уровень подтверждения субъекта слишком низкий для этого действия",
  "permission.reason.claimed_closed_set": "Непроверенный агент может только читать, ставить на паузу и сообщать результат",
  "permission.reason.explicit_deny": "Действие явно запрещено политикой",
  "permission.reason.not_granted": "Право на это действие не выдано в этой области",
  "permission.reason.expired": "Срок права истёк",
  "permission.reason.separation_violation": "Нарушено разделение обязанностей: автор не может принять или изменить собственную работу",
  "permission.reason.env_mode_required": "Не указана среда исполнителя: метку приёмки поставить нельзя, повторите позже",
  "permission.reason.pause_owned_by_owner": "Паузу поставил другой субъект: снять её может только владелец или тот, кто её поставил",
  "permission.reason.snapshot_unavailable": "Данные о правах не загружены: команда не выполнена, повторите её",
  "permission.reason.approval_required": "Нужно подтверждение владельца: проверка подтверждения ещё не включена",
  "permission.reason.guard_invalid": "Проверка прав вернула недопустимый ответ: команда не выполнена, повторите её",
};
