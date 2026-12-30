// Что запись пуска (`remote_dispatch`) говорит о попытке сверх её состояния: без этого окно называет снятый владельцем
// пуск ошибкой инфраструктуры, а чужую модель — недоступной.

/** Пуск снят владельцем до отправки: остановкой (до и после неё) либо заморозкой. */
export const withdrawnSql = (attempt: string): string =>
  `EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = ${attempt} AND d.state = 'rejected'
     AND d.last_error_code IN ('stop_before_send', 'stop_requested', 'frozen'))`;

/** Тред ответил не той моделью, что назначена. */
export const modelMismatchSql = (attempt: string): string =>
  `EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = ${attempt} AND d.last_error_code = 'ModelMismatch')`;
