import type { FederationKey } from "../../../core/i18n/keys/federation.ts";

// Ошибки протокола федерации (P31-02, protocol.md §12).
export const FEDERATION_RU: Record<FederationKey, string> = {
  "federation.error.unsupported_protocol": "Версия протокола отправителя не поддерживается.",
  "federation.error.unsupported_kind": "Тип сообщения неизвестен получателю, а отправитель отметил его обязательным.",
  "federation.error.out_of_scope": "Операция вне прав, выданных узлу при допуске.",
  "federation.error.not_admitted": "Отправитель не допущен в кластер.",
  "federation.error.revoked": "Допуск отправителя отозван.",
  "federation.error.quarantined": "Отправитель в карантине: его сообщения не принимаются.",
  "federation.error.stale_epoch": "Эпоха сообщения старше известной получателю; нужно заново согласовать состояние.",
  "federation.error.stale_fence": "Метка попытки устарела: попытка уже передана другому исполнителю.",
  "federation.error.bad_signature": "Подпись сообщения неверна или сообщение не удалось разобрать.",
  "federation.error.wrong_recipient": "Сообщение адресовано другому узлу или другому ключу.",
  "federation.error.replay": "Сообщение уже принято: повторное применение не выполняется.",
  "federation.error.dispatch_conflict": "Поручение с этим идентификатором уже существует с другим содержимым.",
  "federation.error.model_unavailable": "Нужная модель сейчас недоступна на узле.",
  "federation.error.skill_missing": "На узле нет нужного навыка.",
  "federation.error.mcp_unavailable": "Нужный MCP-сервер сейчас недоступен на узле.",
  "federation.error.project_unavailable": "Проект не привязан к узлу или недоступен.",
  "federation.error.capacity_exceeded": "Превышена ёмкость или допустимый размер: узел не принимает новую работу.",
  "federation.error.artifact_corrupt": "Артефакт повреждён: контрольная сумма не совпала.",
  "federation.error.artifact_too_large": "Артефакт больше допустимого размера.",
  "federation.error.git_objects_unavailable": "Нужные объекты репозитория недоступны на узле.",
  "federation.error.buffer_full": "Буфер узла заполнен: новые действия приостановлены.",
  "federation.error.lease_expired": "Срок аренды истёк.",
  "federation.error.offline_limit": "Достигнут предел работы без связи с управляющим узлом.",
  "federation.error.peer_internal": "Внутренняя ошибка удалённого узла.",
};
